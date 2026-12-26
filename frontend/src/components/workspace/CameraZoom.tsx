import { useLayoutEffect, useRef, useState } from 'react';
import { Minus, Plus } from 'lucide-react';
import { useTranslation } from 'react-i18next';

type Point = { x: number; y: number };
const MAX = 4;
const steps = [1, 1.5, 2, 3, MAX];

function gesture(points: Map<number, Point>) {
  const [a, b = a] = points.values();
  return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, distance: Math.hypot(a.x - b.x, a.y - b.y) };
}

// Only the picture scales. Keep the controls, connection state and live badge
// legible and in reach even when inspecting a small area of the print.
export function CameraZoom({ stage, sideways }: { stage: HTMLElement; sideways: boolean }) {
  const { t } = useTranslation();
  const [level, setLevel] = useState(1);
  const adjust = useRef<(zoom: number) => void>(undefined);
  useLayoutEffect(() => {
    const picture = stage.querySelector<HTMLElement>('.ws-camera-picture');
    const canvas = picture?.querySelector('canvas');
    if (!picture || !canvas) return;
    const pointers = new Map<number, Point>();
    let moved = false;
    let zoom = 1, x = 0, y = 0;
    const update = (next: number, from?: Point, to?: Point) => {
      // Use the untransformed size, excluding the letterbox area. A narrow
      // portrait screen can pan sideways well before the frame fills its height.
      const w = picture.clientWidth, h = picture.clientHeight;
      const video = picture.querySelector<HTMLVideoElement>('video[data-playing]');
      const width = video?.videoWidth || canvas.width;
      const height = video?.videoHeight || canvas.height;
      if (!w || !h || !width || !height) return;
      const ratio = sideways ? height / width : width / height;
      const scale = Math.min(MAX, Math.max(1, next));
      const limitX = Math.max(0, (Math.min(w, h * ratio) * scale - w) / 2);
      const limitY = Math.max(0, (Math.min(h, w / ratio) * scale - h) / 2);
      const k = scale / zoom;
      x = Math.min(limitX, Math.max(-limitX, (x - (from?.x ?? 0)) * k + (to?.x ?? 0)));
      y = Math.min(limitY, Math.max(-limitY, (y - (from?.y ?? 0)) * k + (to?.y ?? 0)));
      zoom = scale;
      picture.style.transform = zoom === 1 ? '' : `translate3d(${x}px, ${y}px, 0) scale(${zoom})`;
      setLevel(Math.round(zoom * 10) / 10);
    };
    const point = (e: PointerEvent) => ({ x: e.clientX - stage.clientWidth / 2, y: e.clientY - stage.clientHeight / 2 });
    const down = (e: PointerEvent) => {
      if (e.button !== 0 || pointers.size >= 2) return;
      moved = pointers.size > 0;
      pointers.set(e.pointerId, point(e));
      picture.setPointerCapture(e.pointerId);
    };
    const move = (e: PointerEvent) => {
      const last = pointers.get(e.pointerId);
      if (!last) return;
      const next = point(e);
      if (!moved && Math.hypot(next.x - last.x, next.y - last.y) < 5) return;
      moved = true;
      const from = gesture(pointers);
      pointers.set(e.pointerId, next);
      const to = gesture(pointers);
      update(from.distance ? zoom * to.distance / from.distance : zoom, from, to);
    };
    const end = (e: PointerEvent) => { pointers.delete(e.pointerId); };
    const click = (e: MouseEvent) => { if (moved) e.stopPropagation(); };
    const resize = new ResizeObserver(() => update(1));
    resize.observe(stage);
    adjust.current = update;
    picture.addEventListener('pointerdown', down);
    picture.addEventListener('pointermove', move);
    picture.addEventListener('lostpointercapture', end);
    picture.addEventListener('click', click);
    return () => {
      resize.disconnect();
      adjust.current = undefined;
      picture.style.transform = '';
      picture.removeEventListener('pointerdown', down);
      picture.removeEventListener('pointermove', move);
      picture.removeEventListener('lostpointercapture', end);
      picture.removeEventListener('click', click);
    };
  }, [stage, sideways]);

  return <div className="ws-camera-zoom">
    <button aria-label={t('camera.zoomOut')} disabled={level <= 1}
      onClick={() => adjust.current?.([...steps].reverse().find(v => v < level) ?? 1)}><Minus /></button>
    <button aria-label={t('camera.resetZoom')} onClick={() => adjust.current?.(1)}>{level}×</button>
    <button aria-label={t('camera.zoomIn')} disabled={level >= MAX}
      onClick={() => adjust.current?.(steps.find(v => v > level) ?? MAX)}><Plus /></button>
  </div>;
}
