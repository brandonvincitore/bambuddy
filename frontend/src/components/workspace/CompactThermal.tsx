import { useContext, useLayoutEffect, useRef, useState, type CSSProperties } from 'react';
import { useTranslation } from 'react-i18next';
import { ChevronLeft, ChevronRight, Fan, Thermometer, X } from 'lucide-react';
import type { HeaterSensorKind, PrinterStatus } from '../../api/client';
import type { PresetTriple } from '../../utils/temperatureFanPresets';
import { CompactHeaterHistory } from './CompactHeaterHistory';
import { H2dDiagram } from './H2dDiagram';
import { FanControls, HeaterIcon } from './ThermalControls';
import { ThermalLayout, useHeaterReadings, type FanKey, type FanReading, type HeaterReading } from './thermalLayout';
import './compactThermal.css';

type Reading = HeaterReading | FanReading;
type ReadingId = HeaterSensorKind | `fan-${FanKey}`;
function idOf(item: Reading): ReadingId {
  return 'kind' in item ? item.kind : `fan-${item.key}`;
}

function FanRing({ value }: { value: number }) {
  return <span className="ws-anchor ws-rotor" aria-hidden style={{ '--period': 90 / Math.max(1, value) + 's' } as CSSProperties}>
    <svg viewBox="0 0 40 40" fill="none" strokeWidth="3.4">
      <circle cx="20" cy="20" r="18" stroke="var(--ws-track)" />
      {value > 0 && <circle cx="20" cy="20" r="18" stroke="currentColor" strokeLinecap="round" pathLength="100"
        strokeDasharray="100" strokeDashoffset={100 - Math.min(value, 100)} transform="rotate(-90 20 20)" />}
    </svg>
    <Fan />
  </span>;
}

interface CompactProps {
  printerId: number;
  h2d: boolean;
  status: PrinterStatus;
  fans: FanReading[];
  enabled: boolean;
  fanPresets: PresetTriple;
  history: (kind: HeaterSensorKind, kinds: HeaterSensorKind[]) => void;
  changeFan: (fan: FanKey, speed: number) => void;
}

export function CompactThermal({ printerId, h2d, status, fans, enabled, fanPresets, history, changeFan }: CompactProps) {
  const { t } = useTranslation();
  const diagram = useContext(ThermalLayout) === 'diagram';
  const { heaters, kinds } = useHeaterReadings(status);
  const [highlight, setHighlight] = useState<ReadingId>();
  const [selected, setSelected] = useState<ReadingId>();
  const origin = useRef<HTMLButtonElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  const readings: Reading[] = [...heaters, ...fans];
  const current = heaters.find(item => item.active);
  const pointed = readings.find(item => idOf(item) === highlight) ?? current ?? readings[0];
  const available = enabled ? readings : heaters;
  const inspected = available.find(item => idOf(item) === selected);
  const open = !!inspected;
  const mutedNozzle = current && (current.kind === 'nozzle' ? 'nozzle_2' : 'nozzle');
  const tone = (id: ReadingId) => id === mutedNozzle ? 'inactive' : id;

  // Only keep an ID in state. Live readings and permissions can change
  // during inspection, and a removed fan must never retain its draft.
  useLayoutEffect(() => {
    if (open) {
      closeButton.current?.focus({ preventScroll: true });
    } else {
      origin.current?.focus({ preventScroll: true });
      origin.current = null;
      setSelected(undefined);
    }
  }, [open]);
  function inspect(item: Reading, from: HTMLButtonElement) {
    origin.current = from;
    setSelected(idOf(item));
  }
  function step(offset: number) {
    const index = available.findIndex(item => idOf(item) === selected);
    setSelected(idOf(available[(index + available.length + offset) % available.length]));
  }
  const close = () => setSelected(undefined);

  function row(item: Reading) {
    const id = idOf(item);
    const heater = 'kind' in item;
    const goal = heater && item.target && item.target > 0 ? Math.round(item.target) : null;
    return <button key={id} type="button" data-reading={id} data-tone={tone(id)}
      data-highlight={pointed === item || undefined} data-off={!heater && item.value === 0 || undefined}
      onPointerEnter={event => { if (event.pointerType !== 'touch') setHighlight(id); }}
      onFocus={() => setHighlight(id)} onClick={event => inspect(item, event.currentTarget)}
      aria-haspopup="dialog" disabled={!heater && !enabled} aria-current={heater && item.active || undefined}
      title={heater ? t('printers.heaterHistory.openLabel') : t('printers.control.setFanSpeed', { fan: item.label })}
      aria-label={heater ? undefined : `${item.value}% ${item.label}`}>
      {heater ? <>
        {!diagram && <HeaterIcon kind={item.kind} />}
        <span className="ws-compact-name">{item.label}</span>
        <span className="ws-anchor ws-compact-value"><b>{Math.round(item.value)}°C</b>
          {goal != null && <small><span aria-hidden>/ {goal}°</span><span className="sr-only">{t('workspace.target', { value: goal })}</span></small>}
        </span>
      </> : <>
        <FanRing value={item.value} />
        <span className="ws-compact-speed"><span className="ws-compact-name">{item.shortLabel}</span>
          <span className="ws-compact-value"><b>{item.value}%</b></span>
        </span>
      </>}
    </button>;
  }
  const temperatures = t('workspace.temperatures');
  const cooling = t('printers.airduct.cooling');
  return <div className="ws-compact">
    <div className="ws-compact-overview" inert={open} aria-hidden={open || undefined}
      onPointerLeave={e => { if (!e.currentTarget.querySelector(':focus-visible')) setHighlight(undefined); }}
      onBlur={e => { if (!e.currentTarget.contains(e.relatedTarget)) setHighlight(undefined); }}>
      <div className="ws-compact-heat" role="group" aria-label={temperatures}>
        <h3 title={temperatures}><Thermometer aria-hidden /><span>{temperatures}</span></h3>
        {heaters.length ? heaters.map(row) : <div className="ws-empty">{t('workspace.noSensors')}</div>}
      </div>
      {diagram && <button type="button" className="ws-thermal-machine" data-tone={tone(idOf(pointed))}
        aria-label={t('workspace.thermalInspect', { name: pointed.label })} aria-haspopup="dialog"
        disabled={!enabled && 'key' in pointed} onClick={event => inspect(pointed, event.currentTarget)}>
        <H2dDiagram id={idOf(pointed)} />
      </button>}
      <div className="ws-compact-air" role="group" aria-label={cooling}>
        <h3 title={cooling}><Fan aria-hidden /><span>{cooling}</span></h3>
        {fans.map(row)}
      </div>
    </div>
    {inspected && <div className="ws-compact-detail" role="dialog" aria-label={inspected.label} data-tone={tone(idOf(inspected))}
      onKeyDown={event => { if (event.key === 'Escape') { event.stopPropagation(); close(); } }}>
      {h2d && <div className="ws-thermal-machine"><H2dDiagram id={idOf(inspected)} detail /></div>}
      <div className="ws-compact-inspector">
        <div className="ws-inspect-head">
          <h3 title={inspected.label}>{'kind' in inspected ? inspected.label : inspected.shortLabel}</h3>
          {available.length > 1 && <>
            <button type="button" onClick={() => step(-1)} aria-label={t('common.previous')}><ChevronLeft /></button>
            <button type="button" onClick={() => step(1)} aria-label={t('common.next')}><ChevronRight /></button>
          </>}
          <button type="button" ref={closeButton} onClick={close} aria-label={t('common.close')}><X /></button>
        </div>
        {'kind' in inspected ?
          <CompactHeaterHistory key={inspected.kind} printerId={printerId} kind={inspected.kind} kinds={kinds}
            current={inspected.value} target={inspected.target} expand={() => history(inspected.kind, kinds)} /> :
          <div className="ws-fan-setting">
            <FanControls key={inspected.key} fan={inspected} presets={fanPresets} close={close}
              apply={value => { changeFan(inspected.key, value); close(); }} />
          </div>}
      </div>
    </div>}
  </div>;
}
