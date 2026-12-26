import { useId, useMemo, useState, type KeyboardEvent, type PointerEvent } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Expand } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { api, type HeaterHistoryPoint, type HeaterSensorKind } from '../../api/client';
import { formatRelativeTime, formatTimeInput } from '../../utils/date';
import { heaterSamples } from '../../utils/heaterHistory';
import { heaterLabel } from '../../utils/heaterLabel';
import { useUiSettings } from '../../hooks/useUiSettings';
import './compactHeaterHistory.css';

interface CompactHeaterHistoryProps {
  printerId: number;
  kinds: HeaterSensorKind[];
  kind: HeaterSensorKind;
  current: number;
  target?: number;
  expand: () => void;
}

const ranges = [
  { minutes: 15, label: '15m' },
  { minutes: 60, label: '1h' },
  { minutes: 360, label: '6h' },
];

type Reading = { value: number; target: number | null; time: number };

function makePlot(points: HeaterHistoryPoint[] | undefined, end: number, minutes: number, current: number, target?: number) {
  if (!points?.length) return null;
  const duration = minutes * 60_000;
  const start = end - duration;
  // Include the live endpoint in the same gap detection as archived samples.
  const rows = heaterSamples([...points, { recorded_at: new Date(end).toISOString(), value: current, target: target ?? null }]);
  const segments: Reading[][] = [];
  const samples: Reading[] = [];
  let segment: Reading[] = [];
  for (const { time, value, target } of rows) {
    if (time < start || time > end) continue;
    if (value == null) {
      segment = [];
      continue;
    }
    if (!segment.length) segments.push(segment);
    const reading = { time, value, target };
    segment.push(reading);
    samples.push(reading);
  }
  if (samples.length <= 1) return null;

  const values = samples.flatMap(s => s.target && s.target > 0 ? [s.value, s.target] : [s.value]);
  const low = Math.min(...values);
  const high = Math.max(...values);
  const unit = high - low > 70 ? 10 : high - low > 16 ? 5 : 1;
  const mid = unit * Math.round((high + low) / (2 * unit));
  const half = Math.max(3, Math.ceil(Math.max(mid - low, high - mid) / unit) * unit);
  const x = (time: number) => (time - start) * 100 / duration;
  const y = (value: number) => 50 - 38 * (value - mid) / half;
  const ticks = [mid + half, mid, mid - half];
  // Each run closes separately so neither the fill nor the setpoint bridges outages.
  const paths = segments.map(run => {
    const first = x(run[0].time);
    const last = x(run[run.length - 1].time);
    const line = 'M' + run.map(p => x(p.time) + ',' + y(p.value)).join('L');
    // Keep equal targets on one path so short minute intervals still look dashed at 6h.
    const goal = run.map(({ time, target }, i) => {
      if (!target || target < 0 || !run[i + 1]) return '';
      const move = target === run[i - 1]?.target ? '' : 'M' + x(time) + ',' + y(target);
      return move + 'H' + x(run[i + 1].time);
    }).join('');
    return { line: line + 'H' + last, area: line + 'V100H' + first + 'Z', goal };
  });
  return { samples, ticks, x, y, paths };
}

export function CompactHeaterHistory({ printerId, kind, kinds, current, target, expand }: CompactHeaterHistoryProps) {
  const { t } = useTranslation();
  const { data: settings } = useUiSettings();
  const gradient = useId();
  const [range, setRange] = useState(ranges[1]);
  const [cursor, setCursor] = useState<number | null>(null);
  const hours = range.minutes === 360 ? 6 : 1;
  const { data, dataUpdatedAt, isLoading, error } = useQuery({
    queryKey: ['printer-sensor-history', printerId, hours, kinds.join(',')],
    queryFn: () => api.getPrinterSensorHistory(printerId, hours, kinds),
    refetchInterval: 60_000,
  });
  const points = data?.series.find(s => s.sensor_kind === kind)?.data;
  const plot = useMemo(() => makePlot(points, dataUpdatedAt, range.minutes, current, target),
    [points, dataUpdatedAt, range.minutes, current, target]);
  const samples = plot?.samples ?? [];
  const last = samples.length - 1;
  const selected = cursor === null ? -1 : samples.findIndex(s => s.time === cursor);
  const index = selected < 0 ? last : selected;
  const reading = samples[index] ?? { value: current, target };
  const value = Math.round(reading.value * 10) / 10;
  const goal = reading.target && reading.target > 0 ? Math.round(reading.target) : null;
  const targetLabel = goal ? t('workspace.target', { value: goal }) : '';
  const now = t('common.now');
  const time = index === last ? now : dataUpdatedAt - reading.time < 3_600_000
    ? formatRelativeTime(new Date(reading.time).toISOString(), settings?.time_format, t)
    : formatTimeInput(new Date(reading.time), settings?.time_format);
  const label = heaterLabel(kind, kinds.includes('nozzle_2'), t);

  function scrub(e: PointerEvent<HTMLDivElement>) {
    if (!plot) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const x = (e.clientX - rect.left) * 100 / rect.width;
    const distance = (s: Reading) => Math.abs(plot.x(s.time) - x);
    const nearest = samples.reduce((a, b) => distance(a) < distance(b) ? a : b);
    setCursor(nearest === samples[last] ? null : nearest.time);
  }

  function step(e: KeyboardEvent<HTMLDivElement>) {
    const next: Record<string, number> = {
      ArrowLeft: index - 1, ArrowDown: index - 1, ArrowRight: index + 1, ArrowUp: index + 1, Home: 0, End: last,
    };
    if (next[e.key] == null) return;
    e.preventDefault();
    e.stopPropagation();
    setCursor(next[e.key] >= last ? null : samples[Math.max(0, next[e.key])].time);
  }

  return <div className="ws-compact-history">
    <div className="ws-compact-metrics">
      <div><b>{value}°C</b>{goal != null && <small>
        <span aria-hidden>/ {goal}°</span><span className="sr-only">{targetLabel}</span>
      </small>}</div>
      <div role="group" aria-label={t('amsHistory.range')}>
        {ranges.map(r => <button type="button" key={r.minutes} aria-pressed={range === r}
          onClick={() => { setRange(r); setCursor(null); }}>{r.label}</button>)}
      </div>
    </div>
    {plot ? <div className="ws-compact-chart" tabIndex={0} role="slider" aria-label={label + ' · ' + t('printers.heaterHistory.title')}
      aria-valuemin={0} aria-valuemax={last} aria-valuenow={index} aria-valuetext={[time, value + '°C', targetLabel].filter(Boolean).join(', ')}
      onPointerDown={e => { e.currentTarget.setPointerCapture(e.pointerId); scrub(e); }}
      onPointerMove={e => { if (e.pointerType === 'mouse' || e.buttons) scrub(e); }}
      onPointerLeave={e => { if (e.pointerType === 'mouse') setCursor(null); }}
      onPointerCancel={() => setCursor(null)} onBlur={() => setCursor(null)} onKeyDown={step}>
      {plot.ticks.map(tick => <span key={tick} style={{ top: plot.y(tick) + '%' }} aria-hidden>{tick}°</span>)}
      <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden>
        <defs><linearGradient id={gradient} gradientUnits="userSpaceOnUse" x1="0" y1="0" x2="0" y2="100">
          <stop stopColor="var(--ws-series)" stopOpacity=".28" />
          <stop offset="1" stopColor="var(--ws-series)" stopOpacity=".01" />
        </linearGradient></defs>
        {plot.paths.map(({ line, area, goal }, i) => <g key={i}>
          <path d={area} fill={`url(#${gradient})`} />
          <path d={line} fill="none" stroke="var(--ws-series)" strokeWidth="1.9" strokeLinejoin="round"
            strokeLinecap="round" vectorEffect="non-scaling-stroke" />
          <path d={goal} fill="none" stroke="var(--ws-text)" strokeOpacity=".72" strokeDasharray="3 4" vectorEffect="non-scaling-stroke" />
        </g>)}
      </svg>
      <i aria-hidden style={{ left: plot.x(reading.time) + '%' }}><i style={{ top: plot.y(reading.value) + '%' }} /></i>
    </div> : <div className="ws-compact-message" role="status">
      {isLoading ? t('common.loading') : error ? t('printers.heaterHistory.error') : t('printers.heaterHistory.empty')}
    </div>}
    <div className="ws-compact-time">
      <button type="button" onClick={expand} title={t('printers.heaterHistory.openLabel')}
        aria-label={t('printers.heaterHistory.openLabel')}><Expand size={14} aria-hidden /></button>
      {plot && <><span>−{range.label}</span><b>{index !== last && time}</b><span>{now}</span></>}
    </div>
  </div>;
}
