import { ApiError, getAuthToken } from '../api/client';
import type { openWebRtcCamera } from './webrtcCamera';

type Options = Parameters<typeof openWebRtcCamera>[0];

function mediaSource() {
  const managed = (window as Window & { ManagedMediaSource?: typeof MediaSource }).ManagedMediaSource;
  return [managed, window.MediaSource].find(source =>
    source?.isTypeSupported?.('video/mp4; codecs="avc1.42E01E"'));
}

export function supportsMp4Camera() {
  return !!mediaSource() && typeof URL.createObjectURL === 'function';
}

// The printer's H.264 profile and level can differ from either smaller
// encoder's. Read them from the avcC decoder configuration in the MP4 init
// segment. Fetch can split the header at any byte, including inside avcC.
function avcType(init: Uint8Array, start: number, end: number) {
  for (let i = Math.max(0, start - 7); i + 7 < end; i++) {
    if (init[i] !== 0x61 || init[i + 1] !== 0x76 || init[i + 2] !== 0x63 ||
        init[i + 3] !== 0x43 || init[i + 4] !== 1) continue;
    const profile = Array.from(init.subarray(i + 5, i + 8), b => b.toString(16).padStart(2, '0')).join('');
    return `video/mp4; codecs="avc1.${profile}"`;
  }
}

// Serialize append and remove operations. Reading one chunk at a time keeps
// backpressure on fetch instead of growing a second queue of video in JS.
function update(buffer: SourceBuffer, signal: AbortSignal, write: () => void) {
  return new Promise<void>((resolve, reject) => {
    const cancel = () => reject(signal.reason);
    signal.addEventListener('abort', cancel, { once: true });
    buffer.addEventListener('updateend', () => {
      signal.removeEventListener('abort', cancel);
      resolve();
    }, { once: true, signal });
    write();
  });
}

async function pump(source: MediaSource, reader: ReadableStreamDefaultReader<Uint8Array<ArrayBuffer>>,
  video: HTMLVideoElement, signal: AbortSignal, count: (size: number) => void, fail: () => void) {
  const init = new Uint8Array(64 * 1024);
  let used = 0;
  let buffer: SourceBuffer | undefined;
  while (!signal.aborted) {
    const { value, done } = await reader.read();
    if (signal.aborted) return;
    if (done) return fail();
    count(value.length);
    let chunk = value;
    if (!buffer) {
      const length = Math.min(init.length - used, value.length);
      init.set(value.subarray(0, length), used);
      const type = avcType(init, used, used + length);
      used += length;
      if (!type) {
        if (used === init.length) return fail();
        continue;
      }
      buffer = source.addSourceBuffer(type);
      buffer.addEventListener('error', fail, { signal });
      buffer.addEventListener('abort', fail, { signal });
      const target = buffer;
      await update(target, signal, () => target.appendBuffer(init.subarray(0, used)));
      chunk = value.subarray(length);
    }
    const target = buffer;
    if (chunk.length && !signal.aborted) await update(target, signal, () => target.appendBuffer(chunk));
    if (signal.aborted) return;
    const ranges = target.buffered;
    const last = ranges.length - 1;
    if (last < 0) continue;
    const edge = ranges.end(last);
    // Skip accumulated delay after a network hiccup, leaving a couple of
    // fragments for playback. WebKit can also evict older ranges itself.
    // Before the first frame WebKit can briefly report a series of tiny
    // ranges within a single fragment. Seeking to the last of them can
    // strand the decoder waiting for a keyframe. Let those ranges settle.
    const behind = edge - video.currentTime > 2 || ranges.start(0) - video.currentTime > 0.1;
    if (!video.seeking && behind && edge - ranges.start(last) >= 0.5) {
      video.currentTime = edge - 0.5;
    }
    const trim = video.currentTime - 6;
    if (trim - ranges.start(0) > 6) await update(target, signal, () => target.remove(0, trim));
  }
}

/** Play the same camera profiles over the authenticated app connection when
 * the receiver can't reach the relay's separate WebRTC media port. */
export async function openMp4Camera({ printerId, profiles, video, token, signal, onPlaying, reconnect }: Options) {
  const Source = mediaSource();
  if (signal.aborted) return;
  if (!Source) return reconnect('fallback');
  const profile = profiles.current;
  const params = new URLSearchParams({ profile });
  const streamToken = token();
  if (streamToken) params.set('token', streamToken);
  const auth = getAuthToken();
  const headers = new Headers();
  if (auth) headers.set('Authorization', `Bearer ${auth}`);
  const response = await fetch(`/api/v1/printers/${printerId}/camera/video?${params}`, {
    method: 'POST', signal, headers, cache: 'no-store', redirect: 'error',
  });
  if (signal.aborted || !response.ok || !response.body || !response.headers.get('content-type')?.startsWith('video/mp4')) {
    void response.body?.cancel().catch(() => {});
    if (signal.aborted) return;
    if (!response.ok) throw new ApiError(response.statusText, response.status);
    return reconnect('fallback');
  }

  const reader = response.body.getReader();
  const lifetime = new AbortController();
  const active = lifetime.signal;
  let url: string | undefined;
  let frame: number | undefined;
  let timer: number | undefined;
  let bytes = 0;
  const close = () => {
    lifetime.abort();
    signal.removeEventListener('abort', close);
    window.clearInterval(timer);
    if (frame != null) video.cancelVideoFrameCallback?.(frame);
    void reader.cancel().catch(() => {});
    if (url) {
      if (video.getAttribute('src') === url) {
        video.removeAttribute('src');
        video.load();
      }
      URL.revokeObjectURL(url);
    }
  };
  signal.addEventListener('abort', close, { once: true });
  const fail = () => {
    if (active.aborted) return;
    close();
    reconnect('fallback');
  };
  const play = () => {
    if (active.aborted || document.hidden) return;
    void video.play().catch(error => {
      // Moving the player into or out of fullscreen can interrupt play().
      if (error?.name !== 'AbortError') fail();
    });
  };

  const sample = () => ({
    now: performance.now(), bytes, time: video.currentTime, quality: video.getVideoPlaybackQuality?.(),
  });
  const report = (fps?: number, bitrate?: number) => onPlaying({
    transport: 'mp4', profile, width: video.videoWidth, height: video.videoHeight, fps, bitrate,
  });
  const firstFrame = () => {
    if (active.aborted || timer != null) return;
    if (!video.videoWidth || !video.videoHeight) {
      frame = video.requestVideoFrameCallback?.(firstFrame);
      return;
    }
    let last = sample();
    let progress = last.now;
    report();
    if (active.aborted) return;
    timer = window.setInterval(() => {
      const current = sample();
      const elapsed = (current.now - last.now) / 1000;
      if (elapsed <= 0) return;
      const received = current.bytes - last.bytes;
      const bitrate = Math.round(8 * received / elapsed);
      const played = current.time - last.time;
      const total = (current.quality?.totalVideoFrames ?? 0) - (last.quality?.totalVideoFrames ?? 0);
      const dropped = (current.quality?.droppedVideoFrames ?? 0) - (last.quality?.droppedVideoFrames ?? 0);
      // Trust frame counters only once we've seen a nonzero count. A moving
      // playback clock alone can mask a decoder that stopped producing frames.
      const counted = (current.quality?.totalVideoFrames ?? 0) > 0;
      const fps = counted ? Math.round(Math.max(0, total - dropped) / elapsed) : undefined;
      const loss = Math.max(0, dropped) / Math.max(1, total);
      const advancing = played > 0 && !video.paused && received > 0 && (!counted || total > dropped);
      if (advancing) progress = current.now;
      if (current.now - progress >= 8000) return fail();
      last = current;
      const poor = !advancing || played < elapsed * 0.75 || loss >= 0.15;
      const clear = advancing && played >= elapsed * 0.95 && loss < 0.03;
      if (profiles.adapt({ fps, bitrate, poor, clear })) return reconnect('quality');
      report(fps, bitrate);
    }, 2000);
  };

  try {
    const source = new Source();
    source.addEventListener('sourceopen', () => {
      void pump(source, reader, video, active, size => { bytes += size; }, fail).catch(fail);
    }, { signal: active, once: true });
    source.addEventListener('sourceclose', fail, { signal: active });
    video.addEventListener('error', fail, { signal: active });
    video.addEventListener('pause', play, { signal: active });
    video.muted = true;
    video.playsInline = true;
    // ManagedMediaSource on iPhone won't open without an AirPlay alternative
    // unless remote playback is disabled *before* attaching the URL.
    video.disableRemotePlayback = true;
    url = URL.createObjectURL(source);
    video.src = url;
    if (typeof video.requestVideoFrameCallback === 'function') frame = video.requestVideoFrameCallback(firstFrame);
    else video.addEventListener('playing', firstFrame, { signal: active });
    play();
  } catch {
    fail();
  }
}
