import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setAuthToken } from '../../api/client';
import { cameraProfiles, type CameraQuality } from '../../utils/cameraQuality';
import { openMp4Camera, supportsMp4Camera } from '../../utils/mp4Camera';

class BufferStub extends EventTarget {
  buffered = { length: 0, start: () => 0, end: () => 0 };
  finish = () => { this.dispatchEvent(new Event('updateend')); };
  appendBuffer = vi.fn(this.finish);
  remove = vi.fn(this.finish);
}

class Source extends EventTarget {
  static isTypeSupported = vi.fn(() => true);
  buffer = new BufferStub();
  addSourceBuffer = vi.fn(() => this.buffer);
}

const high = new Uint8Array([0x61, 0x76, 0x63, 0x43, 1, 0x64, 0, 41]);
const tick = (ms = 0) => vi.advanceTimersByTimeAsync(ms);

function fixture(quality: CameraQuality = 'high') {
  const video = document.createElement('video');
  const counters = { totalVideoFrames: 0, droppedVideoFrames: 0 };
  const play = vi.fn().mockResolvedValue(undefined);
  let paint: () => void;
  Object.defineProperties(video, {
    videoWidth: { value: 1680 }, videoHeight: { value: 1080 }, paused: { value: false },
    play: { value: play }, load: { value: vi.fn() }, getVideoPlaybackQuality: { value: () => ({ ...counters }) },
    requestVideoFrameCallback: { configurable: true, value: (cb: () => void) => { paint = cb; return 11; } },
    cancelVideoFrameCallback: { value: vi.fn() },
  });
  let source: Source;
  let remoteDisabled = false;
  const revoke = vi.fn();
  const create = vi.fn((media: Source) => {
    remoteDisabled = video.disableRemotePlayback;
    source = media;
    return 'blob:live-camera';
  });
  vi.stubGlobal('URL', Object.assign(class extends URL {}, { createObjectURL: create, revokeObjectURL: revoke }));
  const cancel = vi.fn();
  let stream: ReadableStreamDefaultController<Uint8Array>;
  const body = new ReadableStream<Uint8Array>({ start(controller) { stream = controller; }, cancel });
  const send = vi.fn().mockResolvedValue(new Response(body, { headers: { 'Content-Type': 'video/mp4' } }));
  vi.stubGlobal('fetch', send);
  const controller = new AbortController();
  const onPlaying = vi.fn();
  const reconnect = vi.fn();
  const profiles = cameraProfiles(quality);
  return {
    video, play, counters, cancel, create, revoke, send, onPlaying, reconnect, profiles,
    get source() { return source; },
    get remoteDisabledAtAttach() { return remoteDisabled; },
    open: () => openMp4Camera({ printerId: 7, profiles, video, signal: controller.signal,
      token: () => 'abc+123', onPlaying, reconnect }),
    attach: () => source.dispatchEvent(new Event('sourceopen')),
    sendBytes: (bytes: Uint8Array) => stream.enqueue(bytes),
    end: () => stream.close(),
    paint: () => paint(),
    abort: () => controller.abort(),
  };
}

describe('H.264 camera via fragmented MP4', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal('ManagedMediaSource', Source);
    vi.stubGlobal('MediaSource', undefined);
    setAuthToken('test-login');
  });

  afterEach(() => {
    setAuthToken(null);
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('attaches an inline managed player, sends credentials and reports only after a decoded frame', async () => {
    const f = fixture();
    expect(supportsMp4Camera()).toBe(true);
    await f.open();
    expect(f.remoteDisabledAtAttach).toBe(true);
    expect(f.send).toHaveBeenCalledWith('/api/v1/printers/7/camera/video?profile=high&token=abc%2B123',
      expect.objectContaining({ method: 'POST', cache: 'no-store', redirect: 'error' }));
    const init = f.send.mock.calls[0][1];
    expect(init.body).toBeUndefined();
    expect(init.headers.get('Authorization')).toBe('Bearer test-login');
    expect(f.video.muted && f.video.playsInline).toBe(true);
    expect(f.video.src).toBe('blob:live-camera');
    f.attach();
    f.sendBytes(high.slice(0, 3));
    await tick();
    expect(f.source.addSourceBuffer).not.toHaveBeenCalled();
    f.sendBytes(high.slice(3));
    await tick();
    expect(f.source.addSourceBuffer).toHaveBeenCalledWith('video/mp4; codecs="avc1.640029"');
    expect(f.source.buffer.appendBuffer).toHaveBeenCalledWith(high);
    f.video.dispatchEvent(new Event('playing'));
    expect(f.onPlaying).not.toHaveBeenCalled();
    f.paint();
    expect(f.onPlaying).toHaveBeenCalledWith(expect.objectContaining({
      transport: 'mp4', profile: 'high', width: 1680, height: 1080,
    }));
    f.video.dispatchEvent(new Event('pause'));
    expect(f.play).toHaveBeenCalledTimes(2);
    expect(f.send).toHaveBeenCalledTimes(1);
    f.counters.totalVideoFrames = 61;
    f.counters.droppedVideoFrames = 1;
    f.video.currentTime = 2;
    f.sendBytes(new Uint8Array(500_000));
    await tick(2000);
    expect(f.onPlaying).toHaveBeenLastCalledWith(expect.objectContaining({ fps: 30, bitrate: 2_000_000 }));
    f.abort();
    expect(f.video.cancelVideoFrameCallback).toHaveBeenCalledWith(11);
    expect(f.video.hasAttribute('src')).toBe(false);
    expect(f.video.load).toHaveBeenCalledOnce();
    expect(f.revoke).toHaveBeenCalledWith('blob:live-camera');
    expect(f.cancel).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
    expect(f.reconnect).not.toHaveBeenCalled();
  });

  it('uses standard MediaSource on other browsers and serializes appends with live buffer trimming', async () => {
    vi.stubGlobal('ManagedMediaSource', undefined);
    vi.stubGlobal('MediaSource', Source);
    const f = fixture('saver');
    Object.defineProperty(f.video, 'requestVideoFrameCallback', { value: undefined });
    await f.open();
    f.attach();
    const buffer = f.source.buffer;
    buffer.buffered = { length: 1, start: () => 0, end: () => 18 };
    buffer.appendBuffer.mockImplementationOnce(() => {});
    f.sendBytes(new Uint8Array([0x61, 0x76, 0x63, 0x43, 1, 0x42, 0xc0, 30]));
    f.sendBytes(new Uint8Array([5]));
    await tick();
    expect(f.source.addSourceBuffer).toHaveBeenCalledWith('video/mp4; codecs="avc1.42c01e"');
    expect(buffer.appendBuffer).toHaveBeenCalledOnce();
    expect(buffer.remove).not.toHaveBeenCalled();
    buffer.finish();
    await tick();
    expect(f.video.currentTime).toBe(17.5);
    expect(buffer.remove).toHaveBeenCalledWith(0, 11.5);
    expect(buffer.appendBuffer).toHaveBeenCalledTimes(2);
    f.video.dispatchEvent(new Event('playing'));
    expect(f.onPlaying).toHaveBeenCalledWith(expect.objectContaining({ profile: 'saver' }));
    f.abort();
  });

  it('does not seek inside the short disjoint ranges WebKit reports before first paint', async () => {
    const f = fixture();
    await f.open();
    f.attach();
    f.source.buffer.buffered = {
      length: 3, start: (i = 0) => [0, 0.067, 0.15][i], end: (i = 0) => [0.033, 0.1, 0.184][i],
    };
    f.sendBytes(high);
    await tick();
    expect(f.video.currentTime).toBe(0);
    f.abort();
  });

  it('requests a lower Auto profile after sustained dropped frames while retaining the old stream', async () => {
    const f = fixture('auto');
    await f.open();
    f.attach();
    f.sendBytes(high);
    await tick();
    f.paint();
    for (let i = 1; i <= 3; i++) {
      f.counters.totalVideoFrames += 60;
      f.counters.droppedVideoFrames += 12;
      f.video.currentTime += 2;
      f.sendBytes(new Uint8Array(100));
      await tick(2000);
    }
    expect(f.profiles.current).toBe('balanced');
    expect(f.reconnect).toHaveBeenCalledExactlyOnceWith('quality');
    expect(f.cancel).not.toHaveBeenCalled();
    f.abort();
  });

  it.each(['clock', 'decoder'])('releases the player when the %s stalls', async stall => {
    const f = fixture();
    await f.open();
    f.attach();
    f.sendBytes(high);
    await tick();
    f.counters.totalVideoFrames = 1;
    f.paint();
    for (let i = 1; i <= 4; i++) {
      if (stall === 'decoder') f.video.currentTime += 2;
      else f.counters.totalVideoFrames += 60;
      f.sendBytes(new Uint8Array(20));
      await tick(2000);
    }
    expect(f.reconnect).toHaveBeenCalledExactlyOnceWith('fallback');
    expect(f.cancel).toHaveBeenCalledOnce();
    expect(f.revoke).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each(['abort', 'decode', 'end', 'invalid init', 'unsupported codec'])('cleans up on %s during startup', async reason => {
    const f = fixture();
    await f.open();
    f.attach();
    if (reason === 'abort') {
      f.source.buffer.appendBuffer.mockImplementationOnce(() => {});
      f.sendBytes(high);
      await tick();
      f.abort();
      f.source.buffer.finish();
    } else if (reason === 'decode') {
      f.sendBytes(high);
      await tick();
      f.source.buffer.dispatchEvent(new Event('error'));
    } else if (reason === 'end') f.end();
    else if (reason === 'invalid init') f.sendBytes(new Uint8Array(65536));
    else {
      f.source.addSourceBuffer.mockImplementationOnce(() => { throw new Error('Unsupported codec'); });
      f.sendBytes(high);
    }
    await tick();
    f.paint();
    f.source.dispatchEvent(new Event('sourceclose'));
    f.abort();
    if (reason === 'abort') expect(f.reconnect).not.toHaveBeenCalled();
    else expect(f.reconnect).toHaveBeenCalledExactlyOnceWith('fallback');
    expect(f.onPlaying).not.toHaveBeenCalled();
    if (reason !== 'end') expect(f.cancel).toHaveBeenCalledOnce();
    expect(f.revoke).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('does not attach a response delivered after cancellation', async () => {
    const f = fixture();
    const opening = f.open();
    f.abort();
    await opening;
    expect(f.cancel).toHaveBeenCalledOnce();
    expect(f.create).not.toHaveBeenCalled();
    expect(f.reconnect).not.toHaveBeenCalled();
  });

  it('surfaces authentication failures to the session owner', async () => {
    const f = fixture();
    f.send.mockResolvedValueOnce(new Response(null, { status: 403 }));
    await expect(f.open()).rejects.toMatchObject({ status: 403 });
    expect(f.create).not.toHaveBeenCalled();
    expect(f.reconnect).not.toHaveBeenCalled();
  });

  it('skips incompatible browsers before opening a transport', async () => {
    const f = fixture();
    vi.stubGlobal('ManagedMediaSource', class extends Source {
      static isTypeSupported = vi.fn(() => false);
    });
    expect(supportsMp4Camera()).toBe(false);
    await f.open();
    expect(f.send).not.toHaveBeenCalled();
    expect(f.reconnect).toHaveBeenCalledExactlyOnceWith('fallback');
  });
});
