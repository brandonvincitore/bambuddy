import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { CartesianGrid, Line, LineChart, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { applyTimeFormat, type TimeFormat } from '../../utils/date';
import { HOUR_MS, type Sample, type Sensor } from './climateHistory';

export function ClimateChart({ samples, sensor, target, timeFormat, now }: {
  samples: Sample[]; sensor: Sensor; target?: number; timeFormat?: TimeFormat; now: number;
}) {
  const [hours, setHours] = useState(24);
  const { t, i18n } = useTranslation();
  const unit = sensor === 'humidity' ? '%' : '°C';
  const start = now - hours * HOUR_MS;
  const data = samples.filter(s => s.time >= start && s.time <= now);
  const values = data.flatMap(row => row[sensor] ?? []);
  const low = Math.min(...values);
  const high = Math.max(...values);
  const showLine = target != null && target >= low - 10 && target <= high + 10;
  const floor = Math.floor(Math.min(low, showLine ? target : low) - 1);
  const ceiling = Math.ceil(Math.max(high, showLine ? target : high) + 1);
  const date = new Intl.DateTimeFormat(i18n.language, { month: 'short', day: 'numeric' });
  const time = new Intl.DateTimeFormat(i18n.language, applyTimeFormat({ hour: 'numeric', minute: '2-digit' }, timeFormat));
  const range = values.length ? (low === high ? low + unit : low + '–' + high + unit) : '—';
  return <div className="ws-climate-plot">
    <div className="ws-plot-tools">
      <div>{t('amsHistory.readings')} <b>{range}</b></div>
      <div role="group" aria-label={t('amsHistory.range')}>
        {[6, 24, 168].map(h => <button type="button" key={h} aria-pressed={h === hours} onClick={() => setHours(h)}>
          {h === 168 ? '7d' : h + 'h'}
        </button>)}
      </div>
    </div>
    {values.length ? <div className="ws-plot-frame">
      <ResponsiveContainer width="100%" height="100%" initialDimension={{ width: 302, height: 128 }}>
        <LineChart data={data} margin={{ top: 6, left: 3, bottom: 0, right: 12 }}
          title={t('common.' + sensor) + ' · ' + range}>
          <CartesianGrid vertical={false} stroke="var(--ws-line)" />
          <XAxis type="number" dataKey="time" domain={[start, now]} allowDataOverflow axisLine={false} tickLine={false}
            ticks={[start, start + (now - start) / 2, now]} height={25} fontSize={11} stroke="var(--ws-muted)"
            tickFormatter={n => (hours === 168 ? date : time).format(n)} />
          <YAxis width={39} domain={[sensor === 'humidity' ? Math.max(0, floor) : floor, sensor === 'humidity' ? Math.min(100, ceiling) : ceiling]}
            tickCount={4} allowDecimals={false} axisLine={false} tickLine={false} fontSize={11} stroke="var(--ws-muted)"
            tickFormatter={n => n + (sensor === 'humidity' ? '%' : '°')} />
          {showLine && <ReferenceLine y={target} stroke="var(--ws-muted)" strokeDasharray="4 5" />}
          <Tooltip isAnimationActive={false} cursor={{ stroke: 'var(--ws-muted)' }}
            contentStyle={{ background: 'var(--ws-card)', border: '1px solid var(--ws-line)', borderRadius: 10, fontSize: 12 }}
            labelFormatter={n => date.format(Number(n)) + ' · ' + time.format(Number(n))}
            formatter={v => [v + unit, t('common.' + sensor)]} />
          <Line type="linear" dataKey={sensor} stroke="var(--climate-ink)" strokeWidth={2}
            dot={values.length === 1} activeDot={{ r: 4 }} isAnimationActive={false} />
        </LineChart>
      </ResponsiveContainer>
    </div> : <p className="ws-history-note">{t('amsHistory.collecting')}</p>}
  </div>;
}
