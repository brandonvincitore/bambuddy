import { type RefObject, useEffect, useEffectEvent, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { api, ApiError } from '../api/client';
import { useAuth } from '../contexts/AuthContext';
import { openNativeCamera } from '../utils/nativeCamera';
import { workspaceVideo } from '../utils/workspaceVideo';
import { type CameraQuality, type CameraStreamStats } from '../utils/cameraQuality';
import { readCameraFeed } from '../utils/mjpeg';
import { cameraTokenQuery } from './useCameraStreamToken';
import { useCameraViewerId } from './useCameraViewerId';

const STARTUP_MS = 15_000;
const STALL_MS = 10_000;
const MAX_BACKOFF_MS = 30_000;
type State = 'connecting' | 'preview' | 'live' | 'retrying' | 'unavailable';

export function useWorkspaceCamera(
  printerId: number, fallbackFps: number, quality: CameraQuality = 'auto',
  onStreamStats?: (stats: CameraStreamStats | null) => void,
  retryVideoRef?: RefObject<(() => void) | null>,
) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const video = useRef<HTMLVideoElement>(null);
  const standby = useRef<HTMLVideoElement>(null);
  const choice = useEffectEvent(() => quality);
  const select = useRef<((next: CameraQuality) => void) | null>(null);
  const report = useEffectEvent((stats: CameraStreamStats | null) => onStreamStats?.(stats));
  const retry = useRef<() => void>(undefined);
  const viewer = useCameraViewerId();
  const [state, setState] = useState<State>('connecting');
  const { authEnabled, user, loading } = useAuth();
  const userId = user?.id ?? null;
  const ready = !loading && (!authEnabled || userId !== null);
  const client = useQueryClient();

  // A preference change doesn't end the viewer's connection.
  useEffect(() => { select.current?.(quality); }, [quality]);
  useEffect(() => {
    if (!ready) return;
    const tokenQuery = cameraTokenQuery(userId);
    let current: AbortController | undefined;
    let preview: AbortController | undefined;
    let timer: number | undefined;
    let failures = 0;
    let disposed = false;
    let session: ReturnType<typeof workspaceVideo> | undefined;
    let lastMjpeg: CameraStreamStats | undefined;
    const getToken = async () => authEnabled ? (await client.fetchQuery({ ...tokenQuery, retry: false })).token : undefined;
    const expired = () => {
      if (authEnabled) void client.invalidateQueries({ queryKey: tokenQuery.queryKey, refetchType: 'none' });
    };
    // This also covers iPadOS in desktop mode and other browsers on iOS.
    let native = navigator.vendor === 'Apple Computer, Inc.' || /iPhone|iPad|iPod/.test(navigator.userAgent)
      || typeof createImageBitmap !== 'function';

    const stopMjpeg = () => {
      window.clearTimeout(timer);
      timer = undefined;
      current?.abort();
      current = undefined;
      lastMjpeg = undefined;
      // Drop the stale image and release its backing buffer on mobile.
      if (canvas.current) canvas.current.width = 0;
    };

    const stopPreview = () => {
      preview?.abort();
      preview = undefined;
      if (!current && canvas.current?.width) canvas.current.width = 0;
    };

    // The camera's first validated JPEG is usually available a keyframe
    // before video. Borrow it from the same broadcaster, never start a
    // competing snapshot capture. Drop this reader after just one image.
    const previewFirstFrame = (token?: string) => {
      const network = (navigator as Navigator & { connection?: { saveData?: boolean } }).connection;
      if (network?.saveData) return;
      const controller = new AbortController();
      preview = controller;
      const { signal } = controller;
      const end = window.setTimeout(() => controller.abort(), 3500);
      const begin = window.setTimeout(() => {
        const params = new URLSearchParams({ fps: String(fallbackFps), viewer });
        if (token) params.set('token', token);
        try {
          openNativeCamera(`/api/v1/printers/${printerId}/camera/stream?${params}`, fallbackFps, signal, image => {
            const target = canvas.current;
            if (!target || signal.aborted) return;
            target.width = image.naturalWidth;
            target.height = image.naturalHeight;
            const ctx = target.getContext('2d');
            if (ctx) {
              ctx.drawImage(image, 0, 0);
              setState('preview');
            }
            controller.abort();
          }, () => controller.abort());
        } catch { controller.abort(); }
      }, 180);
      signal.addEventListener('abort', () => {
        window.clearTimeout(begin);
        window.clearTimeout(end);
      }, { once: true });
    };

    const stop = () => {
      stopPreview();
      session?.stop();
      session = undefined;
      stopMjpeg();
      report(null);
    };
    const forbidden = () => {
      stop();
      setState('unavailable');
    };

    const connect = async () => {
      if (disposed || document.hidden || current) return;
      window.clearTimeout(timer);
      const controller = new AbortController();
      current = controller;
      setState('connecting');
      const { signal } = controller;
      const fps = choice() === 'saver' ? Math.min(4, fallbackFps) : fallbackFps;
      let painted = 0;
      let queued: Blob | undefined;
      let decoding = false;

      const failed = (stalled = false) => {
        if (signal.aborted) return;
        stopMjpeg();
        report(null);
        if (document.hidden) return;
        // Do not leave a stale image labelled as live. A failed first
        // attempt must recover too, even if the server sent no data at all.
        setState(++failures > 1 ? 'unavailable' : 'retrying');
        // On repeated stalls leave the broadcaster enough time to retire
        // the stuck upstream after its five-second grace period.
        const minimum = stalled && failures > 1 ? 6000 : 1000;
        const backoff = Math.min(MAX_BACKOFF_MS, Math.max(minimum, 1000 * 2 ** (failures - 1)));
        timer = window.setTimeout(connect, backoff);
      };

      const draw = (image: CanvasImageSource, width: number, height: number) => {
        const target = canvas.current;
        if (!target || signal.aborted) return;
        if (target.width !== width) target.width = width;
        if (target.height !== height) target.height = height;
        const context = target.getContext('2d');
        if (!context) throw new Error('Camera canvas unavailable');
        context.drawImage(image, 0, 0);
        // The native decoder can present the same frame more than once.
        // Report the dimensions, never its redraw interval as actual FPS.
        if (!painted) {
          lastMjpeg = { transport: 'mjpeg', width, height };
          report(lastMjpeg);
        }
      };

      const startNative = (url: string) => {
        // Redrawing an img cannot tell us if another frame arrived. Check
        // Bambuddy's upstream timer before calling it live, then periodically.
        const check = async () => {
          if (signal.aborted) return;
          timer = window.setTimeout(() => failed(true), STALL_MS);
          try {
            const status = await api.getCameraStatus(printerId);
            if (signal.aborted) return;
            if (!status.active || status.stalled) return failed(true);
            failures = 0;
            setState('live');
            window.clearTimeout(timer);
            timer = window.setTimeout(check, 5000);
          } catch (error) {
            if (signal.aborted) return;
            if (error instanceof ApiError && error.status === 403) {
              forbidden();
            } else failed();
          }
        };
        openNativeCamera(url, fps, signal, image => {
          draw(image, image.naturalWidth, image.naturalHeight);
          if (painted++ === 0) {
            setState('preview');
            window.clearTimeout(timer);
            timer = window.setTimeout(check, 500);
          }
        }, () => {
          // Image loading does not expose a 401. Mint a fresh token on the
          // next attempt without interrupting other cameras on the page.
          expired();
          failed();
        });
      };

      // Decode at most one frame at a time. Replace any waiting frame so a
      // slower device can catch up without accumulating a playback backlog.
      const receive = async (frame: Blob) => {
        if (signal.aborted) return;
        queued = frame;
        if (decoding) return;
        decoding = true;
        try {
          while (queued && !signal.aborted) {
            const blob = queued;
            queued = undefined;
            // A damaged JPEG needn't interrupt good video. Only a painted
            // frame extends the deadline, so bad data cannot hide a stall.
            const image = await createImageBitmap(blob).catch(() => null);
            if (!image) continue;
            try {
              if (signal.aborted) return;
              draw(image, image.width, image.height);
            } finally {
              image.close();
            }
            // The broadcaster primes new viewers with its last cached JPEG.
            // Wait for a second frame before claiming a live connection.
            painted++;
            if (painted === 1) setState('preview');
            if (painted === 2) {
              failures = 0;
              setState('live');
            }
            window.clearTimeout(timer);
            timer = window.setTimeout(() => failed(true), STALL_MS);
          }
        } catch {
          failed();
        } finally {
          decoding = false;
        }
      };

      timer = window.setTimeout(() => failed(true), STARTUP_MS);
      try {
        const token = await getToken();
        if (signal.aborted) return;
        const params = new URLSearchParams({ fps: String(fps), viewer });
        if (token) params.set('token', token);
        const url = `/api/v1/printers/${printerId}/camera/stream?${params}`;
        if (native) return startNative(url);
        const response = await fetch(url, { signal, cache: 'no-store' });
        if (signal.aborted) return;
        if (!response.ok) {
          if (response.status === 403) throw new ApiError(response.statusText, 403);
          if (response.status === 401 && authEnabled) {
            // Request a new credential on our next attempt, not on a
            // transient camera failure or every page-wide token refresh.
            expired();
          }
          failed();
          return;
        }
        try {
          await readCameraFeed(response, signal, receive);
        } catch (error) {
          // A WebView may not identify as Apple. If the browser rejected a
          // successful multipart response, switch once for this viewer.
          if (signal.aborted || painted || !(error instanceof TypeError) ||
            !response.headers.get('content-type')?.includes('multipart/x-mixed-replace')) throw error;
          native = true;
          stop();
          void connect();
        }
      } catch (error) {
        if (signal.aborted) return;
        if (error instanceof ApiError && error.status === 403) {
          forbidden();
          return;
        }
        failed();
      }
    };

    const startVideo = () => {
      if (disposed || document.hidden || session || !video.current || !standby.current) return;
      if (!current) window.clearTimeout(timer);
      session = workspaceVideo({
        printerId, retrying: !!lastMjpeg, players: [video.current, standby.current], quality: choice(),
        getToken, expired, forbidden, preview: previewFirstFrame,
        latestToken: () => authEnabled ? client.getQueryData<{ token: string }>(tokenQuery.queryKey)?.token : undefined,
        playing: stats => {
          if (preview) stopPreview();
          if (current || timer !== undefined) stopMjpeg();
          failures = 0;
          setState('live');
          report(stats);
        },
        interrupted: () => {
          report(null);
          setState('connecting');
        },
        compatibility: () => {
          stopPreview();
          session?.stop();
          session = undefined;
          if (lastMjpeg) report(lastMjpeg);
          else void connect();
        },
      });
      session.start();
    };
    select.current = next => session?.select(next);
    if (retryVideoRef) retryVideoRef.current = () => {
      if (session) {
        if (!lastMjpeg) session.select(choice());
      } else if (lastMjpeg) {
        report({ ...lastMjpeg, switching: true });
        startVideo();
      }
    };
    const suspend = () => {
      stop();
      setState('connecting');
    };
    const resume = () => { if (!current) startVideo(); };
    const visibility = () => document.hidden ? suspend() : resume();
    retry.current = () => { suspend(); resume(); };
    // Defer until the mount is committed. StrictMode immediately cleans up
    // its first effect, and must not open two concurrent camera requests.
    queueMicrotask(resume);
    document.addEventListener('visibilitychange', visibility);
    window.addEventListener('pagehide', suspend);
    window.addEventListener('pageshow', resume);
    window.addEventListener('online', resume);
    return () => {
      disposed = true;
      stop();
      select.current = null;
      if (retryVideoRef) retryVideoRef.current = null;
      retry.current = undefined;
      document.removeEventListener('visibilitychange', visibility);
      window.removeEventListener('pagehide', suspend);
      window.removeEventListener('pageshow', resume);
      window.removeEventListener('online', resume);
    };
  }, [authEnabled, userId, ready, client, fallbackFps, printerId, viewer, retryVideoRef]);

  return { canvas, video, standby, state: ready ? state : 'connecting', retry: () => retry.current?.() };
}
