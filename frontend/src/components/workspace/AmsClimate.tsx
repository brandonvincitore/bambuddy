import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { AlertCircle, ArrowUpRight, ChevronDown, Clock3, Droplet, Thermometer, TrendingUp } from 'lucide-react';
import type { AMSUnit, InventoryRemainResponse, SpoolAssignment } from '../../api/client';
import { useAuth } from '../../contexts/AuthContext';
import { formatDuration } from '../../utils/date';
import { WorkspaceDialog } from './WorkspaceDialog';
import { ClimateChart } from './ClimateChart';
import { GAP_MS, HOUR_MS, humidityRise, outsideSince, type Sensor } from './climateHistory';
import { climateMaterials, over, strictest, type Material, type Target } from './climateTargets';
import { useClimateHistory, useCycle, type ClimatePreferences } from './useClimate';
import type { WorkspaceSlot } from './workspaceSlots';
import './climate.css';

const metrics: Sensor[] = ['humidity', 'temperature'];
const symbol = { humidity: '%', temperature: '°C' };
const icons = { humidity: Droplet, temperature: Thermometer };

function limit(target: Target, sensor: Sensor) {
  return (target.exclusive ? '<' : '≤') + target.value + symbol[sensor];
}

function elapsed(ms: number) {
  const days = Math.floor(ms / (24 * HOUR_MS));
  return days > 0 ? days + 'd ' + Math.floor((ms / HOUR_MS) % 24) + 'h' : formatDuration(ms / 1000);
}

function LimitEditor({ materials, preferences }: {
  materials: Material[]; preferences: ClimatePreferences;
}) {
  const { t } = useTranslation();
  const [saved, setSaved] = useState<boolean>();
  return <>
    <p>{t('amsHistory.limitsHelp')}</p>
    <form onChange={() => setSaved(undefined)} onSubmit={e => {
      e.preventDefault();
      const form = new FormData(e.currentTarget);
      const next = { ...preferences.limits };
      for (const m of materials) {
        const entry = { ...next[m.key] };
        for (const sensor of metrics) {
          const field = form.get(m.key + ':' + sensor);
          if (field) entry[sensor] = Number(field);
          else delete entry[sensor];
        }
        if (Object.keys(entry).length) next[m.key] = entry;
        else delete next[m.key];
      }
      setSaved(preferences.save(next));
    }}>
      {materials.map(m => <fieldset key={m.key}>
        <legend>{m.name} · {m.slots.join(', ')}</legend>
        {metrics.map(sensor => {
          const original = m.original[sensor];
          const name = m.key + ':' + sensor;
          return <label key={name}>
            {t('common.' + sensor)} ({symbol[sensor]})
            <input name={name} type="number" inputMode="decimal" min={0} step="0.1"
              max={Math.max(0, original.value - 0.1)} defaultValue={preferences.limits[m.key]?.[sensor] ?? ''}
              placeholder={limit(original, sensor)} />
          </label>;
        })}
      </fieldset>)}
      <button type="submit" className="ws-action ws-primary">{t('common.save')}</button>
      {saved != null && <p role="status">{t(saved ? 'amsHistory.settingsSaved' : 'amsHistory.notSaved')}</p>}
    </form>
  </>;
}

interface ClimateProps {
  unit: AMSUnit;
  name: string;
  printerId: number;
  slots: WorkspaceSlot[];
  inventory?: InventoryRemainResponse;
  assignments?: SpoolAssignment[];
  preferences: ClimatePreferences;
}

export function AmsClimate({ unit, name, printerId, slots, inventory, assignments, preferences }: ClimateProps) {
  const { t } = useTranslation();
  const { hasPermission } = useAuth();
  const canRead = hasPermission('ams_history:read');
  const [selected, setSelected] = useState<Sensor>();
  const { settings, limits } = preferences;
  const materials = climateMaterials(slots, inventory, settings, limits, assignments);
  const values = {
    temperature: Number.isFinite(unit.temp) ? unit.temp : null,
    humidity: unit.humidity != null && unit.humidity >= 0 && unit.humidity <= 100 ? unit.humidity : null,
  };
  const { holding, after } = useCycle(unit, printerId, settings?.ams_temp_good ?? 28);
  const monitoring = !holding && materials.length > 0;
  // Poll only the small trend window on Home. The full week is loaded on
  // demand and shared with the existing fleet sensor history cache.
  const trend = useClimateHistory(printerId, unit.id, 6, canRead && monitoring && values.humidity != null);
  const history = useClimateHistory(printerId, unit.id, 168, canRead && !!selected);
  const now = Date.now();
  const rise = monitoring && canRead && !trend.isError
    ? humidityRise(trend.data ?? [], now, values.humidity, values.temperature, after) : undefined;
  const targets = { humidity: strictest(materials, 'humidity'), temperature: strictest(materials, 'temperature') };
  const reading = (sensor: Sensor) => values[sensor] != null ? values[sensor] + symbol[sensor] : '—';
  function assessment(sensor: Sensor) {
    const value = values[sensor];
    const target = targets[sensor]?.target;
    if (!monitoring || value == null || !target) return { tone: 'neutral', status: '', outside: false };
    const outside = over(value, target);
    const rapid = sensor === 'humidity' && rise != null;
    const high = sensor === 'humidity' ? settings?.ams_humidity_fair ?? 60 : settings?.ams_temp_fair ?? 35;
    const tone = outside && value > high ? 'high' : outside || rapid ? 'watch' : 'good';
    const status = t(rapid ? 'amsHistory.rising' : outside ? 'amsHistory.outside' : 'amsHistory.inRange');
    return { tone, status, outside };
  }

  const sensor = selected ?? 'humidity';
  const { tone, status, outside } = assessment(sensor);
  const goal = targets[sensor];
  const samples = canRead && !history.isError ? history.data ?? [] : [];
  const latest = samples.at(-1);
  const stale = latest && (now - latest.time > GAP_MS || latest[sensor] == null);
  const since = outside && goal ? outsideSince(samples, sensor, now, v => over(v, goal.target), after) : undefined;
  const rapid = sensor === 'humidity' && rise != null;
  const condition = holding ? t('amsHistory.drying') : !goal ? t('amsHistory.empty') : status;
  const title = name + ' · ' + (slots.length > 1 ? slots[0].label + '–' + slots.at(-1)!.label : slots[0].label);
  const duration = since != null && now - since >= 60_000 ? elapsed(now - since) : undefined;
  const names = goal?.limiting.map(m => m.name).join(', ');
  const unavailable = !canRead ? t('amsHistory.historyOnly') : history.isError ? t('amsHistory.unavailable')
    : history.isLoading ? t('common.loading') : undefined;

  return <>
    <div className="ws-climate">
      {(['temperature', 'humidity'] as const).map(metric => {
        if (values[metric] == null) return null;
        const state = assessment(metric);
        const Icon = state.outside ? AlertCircle : metric === 'humidity' && rapid ? TrendingUp : icons[metric];
        const label = [t('common.' + metric), reading(metric), state.status, t('common.history')].filter(Boolean).join(' · ');
        return <button type="button" key={metric} data-tone={state.tone} aria-haspopup="dialog"
          aria-label={label} title={label} onClick={() => setSelected(metric)}>
          <Icon aria-hidden />{reading(metric)}
        </button>;
      })}
    </div>
    {selected && <WorkspaceDialog className="ws-climate-dialog" title={title} close={() => setSelected(undefined)}>
      <div className="ws-climate-sheet" data-tone={tone}>
        <div className="ws-metric-picker" role="group" aria-label={t('amsHistory.sensor')}>
          {metrics.map(metric => {
            const Icon = icons[metric];
            return <button type="button" key={metric} data-tone={assessment(metric).tone}
              aria-pressed={sensor === metric} onClick={() => setSelected(metric)}>
              <span><Icon aria-hidden />{t('common.' + metric)}</span>
              <strong>{reading(metric)}</strong>
            </button>;
          })}
        </div>
        <div className="ws-climate-state" role="status">
          <div className="ws-climate-summary">
            <strong>{(outside || rapid) && <AlertCircle aria-hidden />}{condition || t('workspace.noSensors')}</strong>
            {rapid && <b><TrendingUp aria-hidden />{t('amsHistory.rise', { points: rise })}</b>}
          </div>
          {monitoring && goal && <div className="ws-climate-goal">
            <span>{t('amsHistory.target')} <b>{limit(goal.target, sensor)}</b> · {goal.target.url
              ? <a href={goal.target.url} target="_blank" rel="noreferrer" aria-label={names + ' · ' + t('amsHistory.guide')}>
                {names}<ArrowUpRight aria-hidden />
              </a> : names}</span>
            {duration && <span title={t('amsHistory.duration', { duration })}>
              <Clock3 aria-hidden /><span aria-hidden>{duration}+</span>
              <span className="sr-only">{t('amsHistory.duration', { duration })}</span>
            </span>}
          </div>}
          {(outside || rapid) && <p>{t(sensor === 'humidity' ? 'amsHistory.inspect' : 'amsHistory.warm')}</p>}
        </div>
        {unavailable ? <p className="ws-history-note">{unavailable}</p> : <>
          {stale && <p className="ws-history-note">{t('amsHistory.stale')}</p>}
          <ClimateChart samples={samples} sensor={sensor} target={monitoring ? goal?.target.value : undefined}
            timeFormat={settings?.time_format} now={now} />
        </>}
        <details className="ws-climate-limits">
          <summary>{t('amsHistory.limit')}<ChevronDown aria-hidden /></summary>
          <div className="ws-climate-note">
            {goal && <p>{t('amsHistory.' + goal.target.source)} · {limit(goal.target, sensor)} · {names}</p>}
            {materials.length > 1 && <p>{t('amsHistory.strictest')}</p>}
            {outside && !unavailable && !stale && <p>
              {duration ? t('amsHistory.duration', { duration }) : t('amsHistory.recent')}
            </p>}
            {sensor === 'humidity' && <p>{t('amsHistory.air')}</p>}
            {canRead && <p>{t('amsHistory.recordingInfo')}</p>}
            {rapid && <p>{t('amsHistory.trendHelp')}</p>}
          </div>
          {materials.length > 0 && <LimitEditor key={materials.map(m => m.key).join(';')}
            materials={materials} preferences={preferences} />}
        </details>
      </div>
    </WorkspaceDialog>}
  </>;
}
