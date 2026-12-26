import { useState } from 'react';
import { Box, Fan } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { HeaterSensorKind } from '../../api/client';
import { buildPresetOptions, type PresetTriple } from '../../utils/temperatureFanPresets';
import type { FanReading } from './thermalLayout';

export function HeaterIcon({ kind }: { kind: HeaterSensorKind }) {
  if (kind === 'chamber') return <Box aria-hidden />;
  return <svg viewBox="0 0 24 24" stroke="currentColor" strokeWidth="1.7" fill="none" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
    <path d={kind === 'bed' ? 'M3 17h18m-16 3h14M7 13c-4-4 4-5 0-10m5 10c-4-4 4-5 0-10m5 10c-4-4 4-5 0-10'
      : 'M7 3h10v6H7zM5 9h14v5l-5 5h-4l-5-5zM12 19v3M8 14h8'} />
  </svg>;
}

export function FanControls({ fan, presets, close, apply }: {
  fan: FanReading; presets: PresetTriple; close: () => void; apply: (value: number) => void;
}) {
  const { t } = useTranslation();
  const [draft, setDraft] = useState(String(fan.value));
  const value = Number(draft);
  const valid = /^\d{1,3}$/.test(draft) && value <= 100;
  const options = buildPresetOptions(presets, '%', t('common.off'))
    .filter((item, index, all) => all.findIndex(other => other.value === item.value) === index);
  return <>
    <div className="ws-fan-reading">
      <span><Fan aria-hidden />{t('common.current')} <strong>{fan.value}%</strong></span>
      <label>
        <input type="number" inputMode="numeric" min={0} max={100} step={1}
          aria-label={t('printers.control.setFanSpeed', { fan: fan.label })} aria-invalid={!valid}
          value={draft} onFocus={e => e.target.select()} onChange={e => setDraft(e.target.value)} />
        %
      </label>
    </div>
    <input type="range" min={0} max={100} value={valid ? value : fan.value} aria-label={fan.label}
      aria-valuetext={(valid ? value : fan.value) + '%'} onChange={e => setDraft(e.target.value)} />
    <div className="ws-fan-presets">
      {options.map(option => <button key={option.value} type="button" aria-pressed={valid && value === option.value}
        onClick={() => setDraft(String(option.value))}>{option.label}</button>)}
    </div>
    <div className="ws-fan-actions">
      <button className="ws-action" type="button" onClick={close}>{t('common.cancel')}</button>
      <button className="ws-action ws-primary" type="button" disabled={!valid || value === fan.value}
        onClick={() => apply(value)}>{t('common.apply')}</button>
    </div>
  </>;
}
