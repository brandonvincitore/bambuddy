import { ApiError, getAuthToken } from '../api/client';
import { sampleCamera, type cameraProfiles, type CameraStreamStats } from './cameraQuality';

interface WebRtcCamera {
  printerId: number;
  profiles: Pick<ReturnType<typeof cameraProfiles>, 'current' | 'adapt'>;
  video: HTMLVideoElement;
  token: () => string | undefined;
  signal: AbortSignal;
  onPlaying: (stats: CameraStreamStats) => void;
  reconnect: (reason: 'quality' | 'fallback') => void;
}

const SAMPLE_MS = 2000;
const STALL_MS = 8000;

/** A single receive-only session. Keep playing until a replacement has
 *  decoded its first frame or the owner ends the session. */
export async function openWebRtcCamera({ printerId, profiles, video, token, signal, onPlaying, reconnect }: WebRtcCamera) {
  const endpoint = `/api/v1/printers/${printerId}/camera/webrtc`;
  const credentials = () => {
    const streamToken = token();
    const auth = getAuthToken();
    const headers = new Headers();
    if (auth) headers.set('Authorization', `Bearer ${auth}`);
    return { params: new URLSearchParams(streamToken ? { token: streamToken } : {}), headers };
  };
  const peer = new RTCPeerConnection({ iceServers: [] });
  let session: string | undefined;
  let profile = profiles.current;
  let frame: number | undefined;
  let monitor: number | undefined;
  let previous: RTCInboundRtpStreamStats | undefined;
  let lastProgress = 0;
  let sampling = false;
  let lastTime = 0;

  const release = () => {
    if (!session) return;
    const { params, headers } = credentials();
    const url = endpoint + '/' + encodeURIComponent(session) + (params.has('token') ? '?' + params : '');
    session = undefined;
    void fetch(url, { method: 'DELETE', headers, keepalive: true, redirect: 'error' }).catch(() => {});
  };
  signal.addEventListener('abort', () => {
    window.clearInterval(monitor);
    if (frame != null) video.cancelVideoFrameCallback?.(frame);
    peer.close();
    video.srcObject = null;
    release();
  }, { once: true });

  const fallback = () => { if (!signal.aborted) reconnect('fallback'); };
  const report = (sample?: ReturnType<typeof sampleCamera>) => {
    onPlaying({ transport: 'webrtc', profile, width: video.videoWidth, height: video.videoHeight,
      fps: sample?.fps, bitrate: sample?.bitrate });
  };

  // A connected ICE pair and a playing clock can outlive a dead video track.
  // Verify forward progress of actual decoded frames when the browser reports
  // them. This also works when a scrolled-offscreen player stops painting.
  const inspect = async () => {
    if (signal.aborted) return;
    if (performance.now() - lastProgress >= STALL_MS) return fallback();
    if (sampling) return;
    sampling = true;
    let inbound: RTCInboundRtpStreamStats | undefined;
    try {
      const stats = await peer.getStats();
      stats.forEach(stat => {
        if (stat.type === 'inbound-rtp' && (stat.kind ?? stat.mediaType) === 'video') inbound = stat;
      });
    } catch {
      // Older WebKit may have only the media element's playback clock.
    } finally {
      sampling = false;
    }
    if (signal.aborted) return;
    const decoding = inbound?.framesDecoded != null && previous?.framesDecoded != null
      ? inbound.framesDecoded > previous.framesDecoded
      : video.currentTime > lastTime;
    lastTime = video.currentTime;
    if (decoding && !video.paused) lastProgress = performance.now();
    const sample = inbound && sampleCamera(inbound, previous);
    previous = inbound;
    if (profiles.adapt(sample)) return reconnect('quality');
    if (sample) report(sample);
  };

  const firstFrame = () => {
    if (signal.aborted || monitor != null) return;
    if (!video.videoWidth || !video.videoHeight) {
      frame = video.requestVideoFrameCallback?.(firstFrame);
      return;
    }
    lastProgress = performance.now();
    report();
    monitor = window.setInterval(inspect, SAMPLE_MS);
    void inspect();
  };
  const play = () => {
    if (signal.aborted || !video.srcObject || document.hidden) return;
    void video.play().catch(error => {
      // A fullscreen move can interrupt the first play() before it resolves.
      // The pause handler resumes it and the startup timeout remains armed.
      if (error?.name !== 'AbortError') fallback();
    });
  };
  // Moving the existing stage into/out of a fullscreen dialog can pause a
  // media element. Resume the *same* stream instead of renegotiating.
  video.addEventListener('pause', play, { signal });
  video.addEventListener('error', fallback, { signal });
  peer.onconnectionstatechange = () => { if (peer.connectionState === 'failed') fallback(); };
  peer.oniceconnectionstatechange = () => { if (peer.iceConnectionState === 'failed') fallback(); };
  peer.ontrack = ({ track, streams }) => {
    if (signal.aborted || track.kind !== 'video') return;
    track.addEventListener('ended', fallback, { signal });
    video.muted = true;
    video.playsInline = true;
    video.srcObject = streams[0] ?? new MediaStream([track]);
    if (typeof video.requestVideoFrameCallback === 'function') frame = video.requestVideoFrameCallback(firstFrame);
    else video.addEventListener('playing', firstFrame, { signal });
    play();
  };

  peer.addTransceiver('video', { direction: 'recvonly' });
  const offer = await peer.createOffer();
  if (signal.aborted) return;
  // All three relay profiles carry H.264. Some browser builds offer only VP8.
  if (!offer.sdp || !/^a=rtpmap:\d+ H264\/90000/im.test(offer.sdp)) return fallback();
  await peer.setLocalDescription(offer);
  if (signal.aborted) return;
  // ICE-lite sends its candidates in the answer. The browser initiates the
  // checks, so no local addresses or external discovery service are needed.
  const sdp = offer.sdp.replace(/^a=(?:candidate:.*|end-of-candidates)(?:\r?\n|$)/gm, '');
  const { headers, params } = credentials();
  headers.set('Content-Type', 'application/json');
  params.set('profile', profile);
  const response = await fetch(`${endpoint}?${params}`, {
    method: 'POST', signal, headers, body: JSON.stringify({ sdp }), cache: 'no-store', redirect: 'error',
  });
  if (!response.ok) throw new ApiError(response.statusText, response.status);
  const answer = await response.json();
  if (!answer?.id || typeof answer.id !== 'string') throw new Error('Missing camera session');
  session = answer.id;
  if (signal.aborted) return release();
  if (typeof answer.sdp !== 'string') throw new Error('Missing camera answer');
  if (answer.profile === 'high' || answer.profile === 'balanced' || answer.profile === 'saver') profile = answer.profile;
  await peer.setRemoteDescription({ type: 'answer', sdp: answer.sdp });
}
