import { useLayoutEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Maximize2 } from 'lucide-react';
import type { HeaterSensorKind } from '../../api/client';
import type { FanKey } from './thermalLayout';

// Fractions of Bambu's original viewBoxes, including the source margins.
// See docs/h2d-diagram.md. The chamber is an area, not a sensor location.
type Location = { view: 'front' | 'back' | 'part' | 'heads'; x: number; y: number };
// Reserve the drawing's footprint while a new view is loading.
const dimensions = {
  front: [594, 669], back: [552, 612], heads: [416, 596], part: [380, 556],
};
const locations: Record<HeaterSensorKind | `fan-${FanKey}`, Location | null> = {
  nozzle: { view: 'front', x: .423, y: .355 },
  nozzle_2: { view: 'front', x: .455, y: .36 },
  bed: { view: 'front', x: .323, y: .509 },
  chamber: { view: 'front', x: .403, y: .702 },
  'fan-part': { view: 'part', x: .21, y: .414 },
  'fan-aux': { view: 'front', x: .185, y: .643 },
  'fan-chamber': { view: 'back', x: .551, y: .556 },
  'fan-aux2': null, // No verified marker for an optional second auxiliary fan.
};
const hotends: Record<'nozzle' | 'nozzle_2', Location> = {
  nozzle: { view: 'heads', x: .626, y: .896 },
  nozzle_2: { view: 'heads', x: .756, y: .896 },
};

export function H2dDiagram({ id, detail = false }: { id: keyof typeof locations; detail?: boolean }) {
  const { t } = useTranslation();
  const art = useRef<HTMLSpanElement>(null);
  const [line, setLine] = useState('');
  const pin = detail && (id === 'nozzle' || id === 'nozzle_2') ? hotends[id] : locations[id];
  const view = pin?.view ?? 'front';
  const caption = id === 'chamber' ? t('workspace.thermalChamber') : view === 'back' ? t('workspace.thermalRear')
    : view === 'part' ? t('workspace.thermalToolhead') : view === 'heads' ? t('workspace.thermalHotends') : 'H2D';
  // Measure only the highlighted reading. A new target, different fan count
  // or a wider neighbor can move the endpoints without a window resize.
  useLayoutEffect(() => {
    const box = art.current;
    const panel = box?.closest('.ws-compact-overview');
    const source = panel?.querySelector('[data-highlight] .ws-anchor');
    if (!box || !source || !pin || detail) {
      setLine('');
      return;
    }
    const dir = id.startsWith('fan-') ? -1 : 1;
    const draw = () => {
      const b = box.getBoundingClientRect();
      const origin = source.getBoundingClientRect();
      const x = (dir > 0 ? origin.right : origin.left) - b.left + dir * 7;
      const y = origin.top - b.top + origin.height / 2;
      const end = b.width * (pin.x - (id === 'chamber' ? .112 : 0));
      const level = b.height * pin.y;
      const gap = Math.abs(x - end);
      const bend = Math.min(Math.abs(y - level), gap * .46);
      const neck = end - dir * Math.min(9, gap * .22);
      setLine(`M${x},${y} H${neck - dir * bend} L${neck},${level} H${end}`);
    };
    draw();
    const observer = new ResizeObserver(draw);
    observer.observe(box);
    observer.observe(source);
    observer.observe(source.closest('button')!);
    return () => observer.disconnect();
  }, [id, pin, detail]);

  const center = pin && { cx: pin.x * 100 + '%', cy: pin.y * 100 + '%' };
  const [width, height] = dimensions[view];
  const radius = detail ? 5 : 3.5;
  return <>
    <span className="ws-thermal-art" ref={art} aria-hidden>
      <img key={view} alt="" width={width} height={height}
        src={`/img/h2d-diagram/${view}.png`} data-view={view} draggable={false} />
      {pin && <svg width="100%" height="100%" fill="currentColor">
        {line && <g strokeLinecap="round" strokeLinejoin="round" fill="none">
          <path d={line} stroke="var(--ws-card)" strokeWidth="3.5" />
          <path d={line} stroke="currentColor" strokeWidth="1.4" />
        </g>}
        {id === 'chamber' ? <ellipse {...center} rx="11.2%" ry="7.2%" fillOpacity=".15"
          stroke="currentColor" strokeWidth="1.3" strokeDasharray="2 3" /> : <>
          <circle {...center} r={radius + 4} fillOpacity=".25" />
          <circle {...center} r={radius} fill="var(--ws-card)" stroke="currentColor" strokeWidth="1.7" />
          <circle {...center} r="1.3" />
        </>}
      </svg>}
    </span>
    <span className="ws-art-caption">{caption}{!detail && <Maximize2 aria-hidden />}</span>
  </>;
}
