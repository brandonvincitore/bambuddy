// Bambuddy's built-in and external feeds both emit a Content-Length on
// every frame. A fetch chunk can end anywhere, even inside the header.
const MAX_HEADER = 1024;
const MAX_FRAME = 8 * 1024 * 1024;

export function createMjpegParser() {
  let header = '';
  let frame: Uint8Array<ArrayBuffer> | undefined;
  let used = 0;

  return (chunk: Uint8Array) => {
    // Skip old frames when a phone receives a burst after network congestion.
    let latest: Uint8Array<ArrayBuffer> | undefined;
    let pos = 0;
    while (pos < chunk.length) {
      if (!frame) {
        header += String.fromCharCode(chunk[pos++]);
        if (header.length > MAX_HEADER) throw new Error('Oversized camera frame header');
        if (!header.endsWith('\r\n\r\n')) continue;
        const length = Number(/^Content-Length:\s*(\d+)\r?$/im.exec(header)?.[1]);
        if (!Number.isInteger(length) || length < 1 || length > MAX_FRAME ||
          !/^Content-Type:\s*image\/jpeg\r?$/im.test(header)) {
          throw new Error('Invalid camera frame');
        }
        frame = new Uint8Array(length);
        header = '';
        used = 0;
      }

      const count = Math.min(chunk.length - pos, frame.length - used);
      frame.set(chunk.subarray(pos, pos + count), used);
      pos += count;
      used += count;
      if (used === frame.length) {
        latest = frame;
        frame = undefined;
      }
    }
    return latest ? new Blob([latest], { type: 'image/jpeg' }) : undefined;
  };
}

// Unlike a multipart img, a fetch reader lets the workspace see a silent
// disconnect and explicitly close the HTTP subscription on mobile.
export async function readCameraFeed(response: Response, signal: AbortSignal, receive: (frame: Blob) => void) {
  // A gateway may deliver a single still. The same no-frame deadline applies.
  if (response.headers.get('Content-Type')?.startsWith('image/')) {
    receive(await response.blob());
    return;
  }
  if (!response.body) throw new Error('Empty camera response');
  const reader = response.body.getReader();
  const parse = createMjpegParser();
  const cancel = () => { void reader.cancel().catch(() => {}); };
  signal.addEventListener('abort', cancel, { once: true });
  try {
    while (!signal.aborted) {
      const { value, done } = await reader.read();
      if (done) throw new Error('Camera stream ended');
      const frame = parse(value);
      if (frame) receive(frame);
    }
  } finally {
    signal.removeEventListener('abort', cancel);
    if (!signal.aborted) cancel(); // e.g. an error part instead of a JPEG
    reader.releaseLock();
  }
}
