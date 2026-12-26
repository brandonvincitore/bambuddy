import { StrictMode } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api, setAuthToken } from '../../api/client';
import * as mp4 from '../../utils/mp4Camera';
import { CameraTile } from '../../components/CameraTile';
import { cameraProfiles, sampleCamera, type CameraQuality } from '../../utils/cameraQuality';

const auth = { authEnabled: true, loading: false, user: { id: 11 } as { id: number } | null };
vi.mock('../../contexts/AuthContext', () => ({ useAuth: () => auth }));

const report = vi.fn();
const send = vi.fn();
const peers: Peer[] = [];
const sdp = 'v=0\r\nm=video 9 UDP/TLS/RTP/SAVPF 96\r\na=recvonly\r\na=rtpmap:96 H264/90000\r\n';
const offer = sdp + 'a=candidate:0 1 udp 1 10.0.0.3 50 typ host\r\na=end-of-candidates\r\n';

class Peer {
  constructor(configuration: RTCConfiguration) {
    this.configuration = configuration;
    peers.push(this);
  }
  configuration: RTCConfiguration;
  track = Object.assign(new EventTarget(), { kind: 'video' });
  stream = { id: 'camera' };
  ontrack?: (event: object) => void;
  onconnectionstatechange?: () => void;
  connectionState = 'connected';
  close = vi.fn();
  addTransceiver = vi.fn();
  createOffer = vi.fn(async () => ({ type: 'offer', sdp: offer }));
  setLocalDescription = vi.fn();
  setRemoteDescription = vi.fn(async () => this.ontrack?.({ track: this.track, streams: [this.stream] }));
  lost = 0;
  frozen = false;
  samples = 0;
  getStats = vi.fn(async () => {
    const n = this.samples++;
    return new Map([['video', {
      type: 'inbound-rtp', kind: 'video', id: '0', timestamp: 2000 * n,
      packetsReceived: 120 * n, packetsLost: this.lost * n,
      framesDecoded: this.frozen ? 0 : n * 60, bytesReceived: n * 500_000,
    }]]);
  });
}

const advance = async (ms = 0) => { await act(async () => { await vi.advanceTimersByTimeAsync(ms); }); };
const requests = (method: string) => send.mock.calls.filter(([, init]) => (init.method ?? 'GET') === method);
const play = vi.fn();
let client: QueryClient;
let video: HTMLVideoElement;
const retryVideoRef = { current: null as (() => void) | null };

function camera(quality: CameraQuality = 'auto', rotation = 0) {
  return <StrictMode><QueryClientProvider client={client}>
    <CameraTile mode="live" connected minimal printerId={1} printerName="H2D" cameraRotation={rotation}
      quality={quality} retryVideoRef={retryVideoRef} onStreamStats={stats => report(stats)} actionLabel="Expand" onClick={vi.fn()} snapshotIntervalMs={10000} />
  </QueryClientProvider></StrictMode>;
}

function mount(quality: CameraQuality = 'auto') {
  const view = render(camera(quality));
  video = view.container.querySelector('video')!;
  for (const player of view.container.querySelectorAll('video')) Object.defineProperties(player, {
    videoWidth: { value: 1680 }, videoHeight: { value: 1080 }, paused: { value: false },
  });
  return view;
}

async function renderFrame(index = 0) {
  fireEvent.playing(document.querySelectorAll('video')[index]);
  await advance();
}

describe('Workspace WebRTC', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    auth.user = { id: 11 };
    auth.authEnabled = true;
    client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    client.setQueryData(['camera-stream-token', 11], { token: 'abc+123' });
    setAuthToken('test-login');
    vi.spyOn(navigator, 'vendor', 'get').mockReturnValue('Apple Computer, Inc.');
    peers.length = 0;
    report.mockReset();
    play.mockReset().mockResolvedValue(undefined);
    vi.spyOn(HTMLMediaElement.prototype, 'play').mockImplementation(play);
    vi.stubGlobal('RTCPeerConnection', Peer);
    send.mockReset().mockImplementation(async (url: string, init: RequestInit) => {
      if (init.method === 'DELETE') return new Response(null, { status: 204 });
      const profile = new URL(url, location.href).searchParams.get('profile');
      return Response.json({ id: 'session-' + peers.length, sdp: 'answer', profile });
    });
    vi.stubGlobal('fetch', send);
  });

  afterEach(() => {
    cleanup();
    setAuthToken(null);
    client.clear();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('shows one early JPEG from the same camera but reserves Live for the video player', async () => {
    mount();
    await advance(180);
    const canvas = document.querySelector('canvas')!;
    const drawImage = vi.fn();
    Object.defineProperty(canvas, 'getContext', { value: () => ({ drawImage }) });
    const frame = document.querySelector('iframe')!;
    const image = frame.contentDocument!.querySelector('img')!;
    expect(image.src).toContain('/camera/stream?fps=8');
    expect(image.src).toContain('token=abc%2B123');
    Object.defineProperties(image, { naturalWidth: { value: 1680 }, naturalHeight: { value: 1080 } });
    fireEvent.load(image);
    expect(drawImage).toHaveBeenCalledOnce();
    expect(frame.isConnected).toBe(false);
    expect(canvas.width).toBe(1680);
    expect(screen.queryByText('Live')).toBeNull();
    await renderFrame();
    expect(canvas.width).toBe(0);
    expect(screen.getByText('Live')).toBeVisible();
    expect(requests('POST')).toHaveLength(1);
  });

  it('cancels the preview immediately on live video, unmount and page hide', async () => {
    const view = mount();
    await advance(190);
    expect(document.querySelector('iframe')).toBeTruthy();
    await renderFrame();
    expect(document.querySelector('iframe')).toBeNull();
    fireEvent(window, new Event('pagehide'));
    fireEvent(window, new Event('pageshow'));
    await advance(200);
    expect(document.querySelector('iframe')).toBeTruthy();
    fireEvent(window, new Event('pagehide'));
    expect(document.querySelector('iframe')).toBeNull();
    fireEvent(window, new Event('pageshow'));
    await advance();
    view.unmount();
    await advance(500);
    expect(document.querySelector('iframe')).toBeNull();
  });

  it('skips the preview for Data saver or when the first video frame arrives quickly', async () => {
    const view = mount('saver');
    await advance(500);
    expect(document.querySelector('iframe')).toBeNull();
    view.unmount();
    mount('high');
    await advance();
    await renderFrame();
    await advance(500);
    expect(document.querySelector('iframe')).toBeNull();
  });

  it('negotiates one private receive-only stream and reports measured playback across fullscreen reparenting', async () => {
    const view = mount();
    await advance();
    expect(peers).toHaveLength(1);
    const peer = peers[0];
    expect(peer.configuration.iceServers).toEqual([]);
    expect(peer.addTransceiver).toHaveBeenCalledWith('video', { direction: 'recvonly' });
    const [[url, init]] = requests('POST');
    expect(url).toBe('/api/v1/printers/1/camera/webrtc?token=abc%2B123&profile=high');
    expect(init.headers.get('Authorization')).toBe('Bearer test-login');
    expect(JSON.parse(init.body)).toEqual({ sdp });
    expect(peer.setRemoteDescription).toHaveBeenCalledWith({ type: 'answer', sdp: 'answer' });
    expect(video.srcObject).toBe(peer.stream);
    expect(video.muted && video.playsInline).toBe(true);
    expect(screen.queryByText('Live')).toBeNull();
    await renderFrame();
    expect(screen.getByText('Live')).toBeVisible();
    await advance(2000);
    expect(report).toHaveBeenLastCalledWith({
      transport: 'webrtc', profile: 'high', width: 1680, height: 1080, fps: 30, bitrate: 2_000_000,
    });
    client.setQueryData(['camera-stream-token', 11], { token: 'next' });
    view.rerender(camera('auto', 90));
    fireEvent.pause(video);
    expect(play).toHaveBeenCalledTimes(2);
    await advance(60_000);
    expect(view.container.querySelector('video')).toBe(video);
    expect(send).toHaveBeenCalledOnce();
    view.unmount();
    expect(video.srcObject).toBeNull();
    expect(peer.close).toHaveBeenCalledOnce();
    expect(requests('DELETE')).toHaveLength(1);
    const [[stop, options]] = requests('DELETE');
    expect(stop).toBe('/api/v1/printers/1/camera/webrtc/session-1?token=next');
    expect(options.keepalive).toBe(true);
    expect(options.headers.get('Authorization')).toBe('Bearer test-login');
    expect(report).toHaveBeenLastCalledWith(null);
  });

  it('waits for a presented frame and cancels its callback on exit', async () => {
    const view = mount();
    video.requestVideoFrameCallback = vi.fn().mockReturnValue(42);
    video.cancelVideoFrameCallback = vi.fn();
    await advance();
    await renderFrame();
    expect(screen.queryByText('Live')).toBeNull();
    act(() => vi.mocked(video.requestVideoFrameCallback).mock.calls[0][0](1, {} as VideoFrameCallbackMetadata));
    await advance();
    expect(screen.getByText('Live')).toBeVisible();
    view.unmount();
    expect(video.cancelVideoFrameCallback).toHaveBeenCalledWith(42);
  });

  it('tolerates a fullscreen move while starting and keeps an anonymous stream credential-free', async () => {
    auth.authEnabled = false;
    setAuthToken(null);
    play.mockRejectedValueOnce(new DOMException('Interrupted', 'AbortError'));
    const view = mount();
    await advance();
    fireEvent.pause(video);
    await renderFrame();
    const [[url, init]] = requests('POST');
    expect(url).toBe('/api/v1/printers/1/camera/webrtc?profile=high');
    expect(init.headers.has('Authorization')).toBe(false);
    expect(screen.getByText('Live')).toBeVisible();
    expect(document.querySelector('iframe')).toBeNull();
    view.unmount();
    expect(requests('DELETE')[0][0]).toBe('/api/v1/printers/1/camera/webrtc/session-1');
  });

  it('hands off Auto profiles only after the replacement renders, with slower recovery', async () => {
    mount();
    await advance();
    peers[0].lost = 12;
    await renderFrame();
    await advance(4000);
    expect(peers).toHaveLength(1);
    await advance(2000);
    expect(peers).toHaveLength(2);
    expect(peers[0].close).not.toHaveBeenCalled();
    expect(requests('POST')[1][0]).toContain('profile=balanced');
    expect(document.querySelector('video[data-playing]')).toBe(video);
    expect(screen.getByText('Live')).toBeVisible();
    await renderFrame(1);
    expect(peers[0].close).toHaveBeenCalledOnce();
    expect(video.srcObject).toBeNull();
    expect(document.querySelector('video[data-playing]')).not.toBe(video);
    await advance(58_000);
    expect(peers).toHaveLength(2);
    await advance(2000);
    expect(peers).toHaveLength(3);
    expect(peers[1].close).not.toHaveBeenCalled();
    await renderFrame();
    expect(peers[1].close).toHaveBeenCalledOnce();
    expect(requests('POST')[2][0]).toContain('profile=high');
  });

  it('keeps manual quality fixed, switching profiles without leaking timers or peers', async () => {
    const view = mount('saver');
    await advance();
    await renderFrame();
    await advance(70_000);
    expect(requests('POST')[0][0]).toContain('profile=saver');
    view.rerender(camera('high'));
    await advance();
    expect(peers[0].close).not.toHaveBeenCalled();
    expect(report).toHaveBeenLastCalledWith(expect.objectContaining({ profile: 'saver', switching: true }));
    expect(requests('POST')[1][0]).toContain('profile=high');
    peers[1].lost = 14;
    await renderFrame(1);
    expect(peers[0].close).toHaveBeenCalledOnce();
    await advance(30_000);
    expect(peers).toHaveLength(2);
    expect(screen.getByText('Live')).toBeVisible();
  });

  it('reuses the source for Auto and High, cancelling superseded changes without losing video', async () => {
    const view = mount();
    await advance();
    await renderFrame();
    view.rerender(camera('high'));
    await advance();
    expect(peers).toHaveLength(1);
    for (const next of ['balanced', 'saver', 'auto'] as const) {
      view.rerender(camera(next));
      await advance();
      expect(screen.getByText('Live')).toBeVisible();
      expect(peers[0].close).not.toHaveBeenCalled();
    }
    expect(peers).toHaveLength(3);
    expect(peers[1].close).toHaveBeenCalledOnce();
    expect(peers[2].close).toHaveBeenCalledOnce();
    await renderFrame(1);
    expect(document.querySelector('video[data-playing]')).toBe(video);
    expect(report.mock.lastCall![0].switching).toBeUndefined();
  });

  it('keeps working video when a change times out and retries the requested quality', async () => {
    const view = mount('high');
    await advance();
    await renderFrame();
    view.rerender(camera('balanced'));
    await advance(4500);
    expect(peers[1].close).toHaveBeenCalledOnce();
    expect(peers[0].close).not.toHaveBeenCalled();
    expect(report).toHaveBeenLastCalledWith(expect.objectContaining({ profile: 'high', switchFailed: true }));
    act(() => retryVideoRef.current?.());
    await advance();
    expect(requests('POST')[2][0]).toContain('profile=balanced');
    await renderFrame(1);
    expect(peers[0].close).toHaveBeenCalledOnce();
    expect(report.mock.lastCall![0].switchFailed).toBeUndefined();
  });

  it('starts Apple devices directly on same-origin video and keeps the first player warm', async () => {
    vi.spyOn(mp4, 'supportsMp4Camera').mockReturnValue(true);
    const open = vi.spyOn(mp4, 'openMp4Camera').mockResolvedValue();
    const view = mount();
    await advance();
    expect(peers).toHaveLength(0);
    const first = open.mock.calls[0][0];
    expect(first.token()).toBe('abc+123');
    act(() => first.onPlaying({ transport: 'mp4', profile: 'high' }));
    view.rerender(camera('balanced'));
    await advance();
    const next = open.mock.calls[1][0];
    expect(next.profiles.current).toBe('balanced');
    expect(next.video).not.toBe(first.video);
    expect(first.signal.aborted).toBe(false);
    act(() => next.onPlaying({ transport: 'mp4', profile: 'balanced' }));
    expect(first.signal.aborted).toBe(true);
    expect(screen.getByText('Live')).toBeVisible();
  });

  it('tries same-origin video if a desktop peer has no media route', async () => {
    vi.spyOn(navigator, 'vendor', 'get').mockReturnValue('Google Inc.');
    vi.spyOn(mp4, 'supportsMp4Camera').mockReturnValue(true);
    const open = vi.spyOn(mp4, 'openMp4Camera').mockResolvedValue();
    mount();
    await advance(4500);
    expect(peers[0].close).toHaveBeenCalledOnce();
    expect(open).toHaveBeenCalledOnce();
    act(() => open.mock.calls[0][0].onPlaying({ transport: 'mp4', profile: 'high' }));
    expect(screen.getByText('Live')).toBeVisible();
  });

  it.each(['startup', 'stalled', 'autoplay', 'peer', 'track'])('falls back to one working WebKit subscription after %s failure', async reason => {
    if (reason === 'autoplay') play.mockRejectedValueOnce(new Error());
    const view = mount();
    await advance();
    if (reason === 'startup') await advance(4500);
    else if (reason !== 'autoplay') {
      await renderFrame();
      if (reason === 'stalled') {
        peers[0].frozen = true;
        await advance(8000);
      } else if (reason === 'peer') {
        peers[0].connectionState = 'failed';
        act(() => peers[0].onconnectionstatechange?.());
      } else fireEvent(peers[0].track, new Event('ended'));
    }
    await advance();
    expect(screen.queryByText('Live')).toBeNull();
    expect(peers[0].close).toHaveBeenCalledOnce();
    expect(requests('DELETE')).toHaveLength(1);
    const frame = document.querySelector('iframe')!;
    expect(frame.contentDocument!.querySelector('img')!.src).toContain('/camera/stream?fps=8');
    expect(document.querySelectorAll('iframe')).toHaveLength(1);
    view.unmount();
    expect(document.querySelector('iframe')).toBeNull();
  });

  it('downgrades unsupported servers once, respecting Data saver and camera authentication', async () => {
    send.mockResolvedValueOnce(new Response('<html></html>'));
    mount('saver');
    await advance();
    expect(peers[0].close).toHaveBeenCalledOnce();
    const url = document.querySelector('iframe')!.contentDocument!.querySelector('img')!.src;
    expect(url).toContain('fps=4');
    expect(url).toContain('token=abc%2B123');
    await advance(18_000);
    expect(peers).toHaveLength(1);
  });

  it('skips signaling entirely when the browser cannot decode H.264', async () => {
    vi.stubGlobal('RTCPeerConnection', class extends Peer {
      createOffer = vi.fn(async () => ({ type: 'offer', sdp: offer.replace('H264', 'VP8') }));
    });
    mount();
    await advance();
    expect(peers[0].close).toHaveBeenCalledOnce();
    expect(document.querySelector('iframe')).toBeTruthy();
    expect(send).not.toHaveBeenCalled();
  });

  it('refreshes expired camera auth for fallback, and stops immediately on forbidden access', async () => {
    const mint = vi.spyOn(api, 'getCameraStreamToken').mockResolvedValue({ token: 'new' });
    send.mockResolvedValueOnce(new Response('', { status: 401 }));
    const view = mount();
    await advance();
    expect(mint).toHaveBeenCalledOnce();
    expect(document.querySelector('iframe')!.contentDocument!.querySelector('img')!.src).toContain('token=new');
    send.mockResolvedValueOnce(new Response('', { status: 403 }));
    view.rerender(camera('balanced'));
    await advance();
    expect(peers).toHaveLength(1);
    fireEvent(window, new Event('pagehide'));
    fireEvent(window, new Event('pageshow'));
    await advance(60_000);
    expect(peers).toHaveLength(2);
    expect(document.querySelector('iframe')).toBeNull();
    expect(screen.getByRole('button', { name: 'Reconnect now' })).toBeVisible();
  });

  it('releases peers on hide and sign out, ignoring late session answers', async () => {
    const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(false);
    let answer!: (value: Response) => void;
    send.mockReturnValueOnce(new Promise(resolve => { answer = resolve; }));
    const view = mount();
    await advance();
    hidden.mockReturnValue(true);
    fireEvent(document, new Event('visibilitychange'));
    expect(peers[0].close).toHaveBeenCalledOnce();
    expect(requests('POST')[0][1].signal.aborted).toBe(true);
    answer(Response.json({ id: 'late', sdp: 'answer' }));
    await advance(30_000);
    expect(requests('DELETE')[0][0]).toContain('webrtc/late?');
    expect(peers[0].setRemoteDescription).not.toHaveBeenCalled();
    hidden.mockReturnValue(false);
    fireEvent(document, new Event('visibilitychange'));
    fireEvent(window, new Event('pageshow'));
    await advance();
    await renderFrame();
    expect(peers).toHaveLength(2);
    auth.user = null;
    view.rerender(camera());
    await advance(60_000);
    expect(screen.queryByText('Live')).toBeNull();
    expect(peers[1].close).toHaveBeenCalledOnce();
    expect(peers).toHaveLength(2);
  });
});

describe('camera profile selection', () => {
  afterEach(() => { Reflect.deleteProperty(navigator, 'connection'); });

  it('honors the browser’s data saving hint, with explicit choice taking priority', () => {
    const policy = { saveData: true, effectiveType: '4g' };
    Object.defineProperty(navigator, 'connection', { value: policy, configurable: true });
    expect(cameraProfiles('auto').current).toBe('saver');
    expect(cameraProfiles('high').current).toBe('high');
    policy.saveData = false;
    policy.effectiveType = '3g';
    expect(cameraProfiles('auto').current).toBe('balanced');
  });

  it('uses recent drop and freeze counts and ignores isolated blips or low source rates', () => {
    const stats = { timestamp: 10, framesDecoded: 10 } as RTCInboundRtpStreamStats;
    const recent = { ...stats, timestamp: 2010, framesDecoded: 14 };
    const profile = cameraProfiles('auto');
    const drops = sampleCamera({ ...recent, framesDropped: 2 }, { ...stats, framesDropped: 0 });
    const freeze = sampleCamera({ ...recent, freezeCount: 1 }, { ...stats, freezeCount: 0 });
    const calm = sampleCamera(recent, stats);
    expect(calm).toMatchObject({ fps: 2, poor: false });
    expect(profile.adapt(drops)).toBe(false);
    expect(profile.adapt(freeze)).toBe(false);
    expect(profile.adapt(calm)).toBe(false);
    expect(profile.adapt(drops)).toBe(false);
    expect(profile.current).toBe('high');
    expect(profile.adapt(freeze)).toBe(false);
    expect(profile.adapt(freeze)).toBe(true);
    expect(profile.current).toBe('balanced');
  });
});
