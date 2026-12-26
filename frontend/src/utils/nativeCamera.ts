// WebKit accepts the HTTP 200 but cancels multipart/x-mixed-replace as soon
// as fetch reads its body. Its native image decoder supports this format.
// A bare img keeps receiving data in WebKit even after src is removed.
// Give the decoder a disposable blank document so abort closes the socket,
// without navigating, reloading or moving the visible workspace player.
export function openNativeCamera(
  url: string, fps: number, signal: AbortSignal,
  paint: (image: HTMLImageElement) => void, failed: () => void,
) {
  const host = document.createElement('iframe');
  host.hidden = true;
  host.setAttribute('aria-hidden', 'true');
  document.body.appendChild(host);
  const doc = host.contentDocument;
  if (!doc?.body) {
    host.remove();
    throw new Error('Camera decoder unavailable');
  }
  const image = doc.createElement('img');
  doc.body.appendChild(image);
  // A multipart image can emit just one load event for the whole stream.
  const draw = () => {
    if (signal.aborted || !image.naturalWidth || !image.naturalHeight) return;
    try { paint(image); } catch { failed(); }
  };
  image.onload = draw;
  image.onerror = () => { if (!signal.aborted) failed(); };
  const interval = window.setInterval(draw, 1000 / fps);
  signal.addEventListener('abort', () => {
    window.clearInterval(interval);
    image.removeAttribute('src');
    host.remove();
  }, { once: true });
  image.src = url;
}
