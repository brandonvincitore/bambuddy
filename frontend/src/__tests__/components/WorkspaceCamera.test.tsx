import { StrictMode } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api, ApiError } from '../../api/client';
import { CameraTile } from '../../components/CameraTile';
import { createMjpegParser } from '../../utils/mjpeg';

const auth = { authEnabled: false, loading: false, user: { id: 7 } };
vi.mock('../../contexts/AuthContext', () => ({ useAuth: () => auth }));

function part(frame = 'jpeg') {
  return `--frame\r\nContent-Type: image/jpeg\r\nContent-Length: ${frame.length}\r\n\r\n${frame}\r\n`;
}
const encode = (s: string) => new TextEncoder().encode(s);
function payload(image: Blob) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error);
    reader.readAsText(image);
  });
}

describe('Bambuddy MJPEG reader', () => {
  it('assembles arbitrarily split frames and skips earlier frames in a burst', async () => {
    const parse = createMjpegParser();
    const frames: string[] = [];
    for (const byte of encode(part('frame 1') + part('frame 2'))) {
      const image = parse(Uint8Array.of(byte));
      if (image) frames.push(await payload(image));
    }
    expect(frames).toEqual(['frame 1', 'frame 2']);
    expect(await payload(parse(encode(part('first') + part('latest')))!)).toBe('latest');
  });

  it('rejects text errors, invalid headers and unbounded allocations', () => {
    for (const data of ['x'.repeat(1025), part().replace('image/jpeg', 'text/plain'),
      part().replace('Length: 4', 'Length: 0'), part().replace('Length: 4', 'Length: 999999999')]) {
      expect(() => createMjpegParser()(encode(data))).toThrow();
    }
  });
});

const draw = vi.fn();
const close = vi.fn();
const decode = vi.fn();
const request = vi.fn();
const paint = { width: 1280, height: 720, close };
function stream() {
  let body!: ReadableStreamDefaultController<Uint8Array>;
  const cancel = vi.fn();
  const response = new Response(new ReadableStream({
    start(controller) { body = controller; }, cancel,
  }), { headers: { 'Content-Type': 'multipart/x-mixed-replace; boundary=frame' } });
  return { body, cancel, response };
}

const advance = async (ms = 0) => { await act(async () => { await vi.advanceTimersByTimeAsync(ms); }); };
const signal = (index: number): AbortSignal => request.mock.calls[index][1].signal;

function show(client: QueryClient, { printerId = 1, mode = 'live' as 'live' | 'paused', rotation = 0, label = 'Expand', click = vi.fn() } = {}) {
  return <StrictMode>
    <QueryClientProvider client={client}>
      <CameraTile printerId={printerId} printerName="Printer" cameraRotation={rotation} mode={mode}
        snapshotIntervalMs={10000} onClick={click} connected minimal actionLabel={label} />
    </QueryClientProvider>
  </StrictMode>;
}

describe('Live workspace camera', () => {
  let client: QueryClient;
  beforeEach(() => {
    vi.spyOn(navigator, 'vendor', 'get').mockReturnValue('Google Inc.');
    auth.authEnabled = false;
    auth.loading = false;
    vi.useFakeTimers();
    request.mockReset();
    draw.mockReset();
    close.mockReset();
    decode.mockReset().mockResolvedValue(paint);
    vi.stubGlobal('fetch', request);
    vi.stubGlobal('createImageBitmap', decode);
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ drawImage: draw } as unknown as CanvasRenderingContext2D);
    client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  });

  afterEach(() => {
    cleanup();
    client.clear();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('plays WebKit MJPEG without fetch and disposes the one decoder on hide, stall and exit', async () => {
    vi.spyOn(navigator, 'vendor', 'get').mockReturnValue('Apple Computer, Inc.');
    auth.authEnabled = true;
    client.setQueryData(['camera-stream-token', 7], { token: 'test' });
    const health = vi.spyOn(api, 'getCameraStatus').mockResolvedValue({ active: true, stalled: false });
    const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(false);
    const view = render(show(client));
    await advance();
    const decoder = () => document.querySelector('iframe');
    const frame = decoder()!;
    const image = frame.contentDocument!.querySelector('img')!;
    expect(image.src).toContain('/printers/1/camera/stream?');
    expect(image.src).toContain('token=test');
    Object.defineProperties(image, { naturalWidth: { value: 1280 }, naturalHeight: { value: 720 } });
    fireEvent.load(image);
    expect(screen.queryByText('Live')).toBeNull();
    await advance(500);
    expect(screen.getByText('Live')).toBeVisible();
    expect(health).toHaveBeenCalledWith(1);
    view.rerender(show(client, { rotation: 90, label: 'Exit fullscreen' }));
    await advance(65_000);
    expect(decoder()).toBe(frame);
    expect(request).not.toHaveBeenCalled();
    expect(draw.mock.calls.length).toBeGreaterThan(60);
    health.mockResolvedValueOnce({ active: true, stalled: true });
    await advance(5000);
    expect(screen.queryByText('Live')).toBeNull();
    expect(decoder()).toBeNull();
    expect(image.hasAttribute('src')).toBe(false);
    await advance(1000);
    expect(decoder()).toBeTruthy();
    hidden.mockReturnValue(true);
    fireEvent(document, new Event('visibilitychange'));
    await advance(60_000);
    expect(decoder()).toBeNull();
    hidden.mockReturnValue(false);
    fireEvent(document, new Event('visibilitychange'));
    await advance();
    expect(decoder()).toBeTruthy();
    view.unmount();
    expect(decoder()).toBeNull();
  });

  it('falls back once when the browser cancels a successful multipart response before the first frame', async () => {
    const source = stream();
    request.mockResolvedValueOnce(source.response);
    const view = render(show(client));
    await advance();
    source.body.error(new TypeError('Load failed'));
    await advance();
    expect(signal(0).aborted).toBe(true);
    expect(document.querySelector('iframe')).toBeTruthy();
    await advance(16_000);
    expect(document.querySelectorAll('iframe')).toHaveLength(1);
    expect(request).toHaveBeenCalledOnce();
    view.unmount();
    expect(document.querySelector('iframe')).toBeNull();
  });

  it('keeps just one subscription for a healthy stream through six minutes, rotations and repeated expansion', async () => {
    auth.authEnabled = true;
    client.setQueryData(['camera-stream-token', 7], { token: 'first' });
    const source = stream();
    request.mockResolvedValue(source.response);
    const view = render(show(client));
    await advance();
    expect(request.mock.calls[0][0]).toContain('token=first');
    expect(screen.queryByText('Live')).toBeNull();
    const canvas = view.container.querySelector('canvas');
    for (let i = 1; i <= 72; i++) {
      source.body.enqueue(encode(part()));
      await advance(5000);
      if (i % 6 === 0) {
        const click = vi.fn();
        const label = i % 12 ? 'Expand' : 'Exit fullscreen';
        client.setQueryData(['camera-stream-token', 7], { token: 'next' + i });
        view.rerender(show(client, { rotation: i % 12 ? 90 : 0, label, click }));
        fireEvent.click(screen.getByRole('button', { name: label }));
        expect(click).toHaveBeenCalledOnce();
        expect(view.container.querySelector('canvas')).toBe(canvas);
      }
    }
    expect(screen.getByText('Live')).toBeVisible();
    expect(draw).toHaveBeenCalledTimes(72);
    expect(close).toHaveBeenCalledTimes(72);
    expect(request).toHaveBeenCalledOnce();
    view.unmount();
    expect(signal(0).aborted).toBe(true);
    expect(source.cancel).toHaveBeenCalledOnce();
  });

  it('recovers from no first frame and stalled video, then offers manual recovery after consecutive failures', async () => {
    const first = stream(), second = stream(), fourth = stream();
    request.mockResolvedValueOnce(first.response).mockResolvedValueOnce(second.response)
      .mockResolvedValueOnce(new Response('', { status: 503 })).mockResolvedValueOnce(fourth.response);
    const view = render(show(client));
    await advance(15_000);
    expect(first.cancel).toHaveBeenCalledOnce();
    expect(signal(0).aborted).toBe(true);
    expect(screen.getByText('Connection lost')).toBeVisible();
    await advance(1000);
    second.body.enqueue(encode(part()));
    await advance();
    expect(screen.queryByText('Live')).toBeNull();
    second.body.enqueue(encode(part()));
    await advance();
    expect(screen.getByText('Live')).toBeVisible();
    await advance(10_000);
    expect(second.cancel).toHaveBeenCalledOnce();
    expect(screen.queryByText('Live')).toBeNull();
    await advance(1000);
    fireEvent.click(screen.getByRole('button', { name: 'Reconnect now' }));
    await advance();
    fourth.body.enqueue(encode(part()));
    await advance();
    expect(screen.queryByText('Live')).toBeNull();
    fourth.body.enqueue(encode(part()));
    await advance(2100);
    expect(screen.getByText('Live')).toBeVisible();
    expect(request).toHaveBeenCalledTimes(4);
    view.rerender(show(client, { mode: 'paused' }));
    expect(signal(3).aborted).toBe(true);
    await advance(120_000);
    expect(request).toHaveBeenCalledTimes(4);
  });

  it('never marks a single cached JPEG live and lets a stalled upstream retire', async () => {
    const first = stream(), second = stream(), third = stream();
    request.mockResolvedValueOnce(first.response).mockResolvedValueOnce(second.response).mockResolvedValueOnce(third.response);
    render(show(client));
    await advance();
    first.body.enqueue(encode(part()));
    await advance(11_000);
    expect(first.cancel).toHaveBeenCalledOnce();
    second.body.enqueue(encode(part()));
    await advance();
    expect(screen.queryByText('Live')).toBeNull();
    await advance(10_000);
    expect(screen.getByRole('button', { name: 'Reconnect now' })).toBeVisible();
    expect(second.cancel).toHaveBeenCalledOnce();
    await advance(5000);
    expect(request).toHaveBeenCalledTimes(2);
    await advance(1000);
    expect(request).toHaveBeenCalledTimes(3);
  });

  it('stops automatic retries when the token endpoint rejects camera access', async () => {
    auth.authEnabled = true;
    const mint = vi.spyOn(api, 'getCameraStreamToken').mockRejectedValue(new ApiError('Forbidden', 403));
    render(show(client));
    await advance(120_000);
    expect(mint).toHaveBeenCalledOnce();
    expect(request).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Reconnect now' })).toBeVisible();
  });

  it('only refreshes a cached authorization on a 401 and reuses it after a disconnect', async () => {
    auth.authEnabled = true;
    client.setQueryData(['camera-stream-token', 7], { token: 'old' });
    const mint = vi.spyOn(api, 'getCameraStreamToken').mockResolvedValue({ token: 'new' });
    const second = stream(), third = stream();
    request.mockResolvedValueOnce(new Response('', { status: 401 })).mockResolvedValueOnce(second.response)
      .mockResolvedValueOnce(third.response);
    render(show(client));
    await advance(1000);
    expect(request.mock.calls[0][0]).toContain('token=old');
    expect(request.mock.calls[1][0]).toContain('token=new');
    second.body.close();
    await advance(2000);
    expect(request.mock.calls[2][0]).toContain('token=new');
    expect(mint).toHaveBeenCalledOnce();
  });

  it('skips a damaged JPEG and drops the stale frame if the stream ends with a camera error', async () => {
    const source = stream();
    request.mockResolvedValueOnce(source.response);
    decode.mockRejectedValueOnce(new Error('Invalid JPEG'));
    const view = render(show(client));
    await advance();
    source.body.enqueue(encode(part()));
    await advance();
    expect(screen.queryByText('Live')).toBeNull();
    source.body.enqueue(encode(part()));
    await advance();
    expect(screen.queryByText('Live')).toBeNull();
    source.body.enqueue(encode(part()));
    await advance();
    expect(screen.getByText('Live')).toBeVisible();
    expect(request).toHaveBeenCalledOnce();
    const canvas = view.container.querySelector('canvas');
    expect(canvas?.width).toBe(1280);
    source.body.enqueue(encode('--frame\r\nContent-Type: text/plain\r\n\r\nError: no camera\r\n'));
    await advance();
    expect(canvas?.width).toBe(0);
    expect(screen.queryByText('Live')).toBeNull();
    expect(source.cancel).toHaveBeenCalledOnce();
  });

  it('waits for auth and stops polling a forbidden camera', async () => {
    auth.loading = true;
    request.mockResolvedValueOnce(new Response('', { status: 403 }));
    const view = render(show(client));
    await advance();
    expect(request).not.toHaveBeenCalled();
    auth.loading = false;
    view.rerender(show(client));
    await advance(120_000);
    expect(request).toHaveBeenCalledOnce();
    expect(screen.getByRole('button', { name: 'Reconnect now' })).toBeVisible();
  });

  it('cancels on hide and printer switches, and ignores a late decode from a previous feed', async () => {
    const first = stream(), second = stream(), third = stream();
    request.mockResolvedValueOnce(first.response).mockResolvedValueOnce(second.response).mockResolvedValueOnce(third.response);
    let resolve!: (value: typeof paint) => void;
    decode.mockReturnValueOnce(new Promise(done => { resolve = done; }));
    const view = render(show(client));
    await advance();
    first.body.enqueue(encode(part()));
    await advance();
    const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
    fireEvent(document, new Event('visibilitychange'));
    expect(signal(0).aborted).toBe(true);
    await advance(90_000);
    expect(request).toHaveBeenCalledOnce();
    hidden.mockReturnValue(false);
    fireEvent(document, new Event('visibilitychange'));
    fireEvent(window, new Event('pageshow'));
    await advance();
    expect(request).toHaveBeenCalledTimes(2);
    view.rerender(show(client, { printerId: 2 }));
    expect(signal(1).aborted).toBe(true);
    await advance();
    resolve(paint);
    await advance();
    expect(close).toHaveBeenCalledOnce();
    expect(draw).not.toHaveBeenCalled();
    expect(request.mock.calls[2][0]).toContain('/printers/2/camera/stream?');
    third.body.enqueue(encode(part()));
    await advance();
    expect(draw).toHaveBeenCalledOnce();
  });
});
