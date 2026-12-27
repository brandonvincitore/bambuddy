import { memo, useContext, useEffect, useId, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { AlertTriangle, Box, ChevronDown, ChevronRight, Ellipsis, Fan, Gauge, Info,
  PackagePlus, Scan, ScanEye, Pause, Play, Printer as PrinterIcon, SlidersHorizontal, Square } from 'lucide-react';
import { AreaChart, Area, ResponsiveContainer, XAxis, YAxis } from 'recharts';
import { heaterSamples } from '../../utils/heaterHistory';
import type { PresetTriple } from '../../utils/temperatureFanPresets';
import { useTranslation } from 'react-i18next';
import { api, ApiError, type Archive, type AMSUnit, type HeaterHistoryPoint, type HeaterSensorKind, type PrintQueueItem, type Printer, type PrinterStatus } from '../../api/client';
import { useAuth } from '../../contexts/AuthContext';
import { useEmbeddedCameras } from '../../contexts/EmbeddedCameraContext';
import { useTheme } from '../../contexts/ThemeContext';
import { getPrinterImage, isPrinterCurrentlyDispatchable, queueAlternativeFor } from '../../utils/printer';
import { formatDuration, type TimeFormat } from '../../utils/date';
import { queueItemDisplayName } from '../../utils/queueItemName';
import { preheatStageLabel } from '../../utils/queuePreheat';
import { PrintPreparation, Standby, UpNext } from './WorkspaceJobs';
import { Workshop } from './workshop/Workshop';
import { PreparedPrints } from './PreparedPrints';
import { WorkspaceMark } from './WorkspaceMark';
import { WorkspaceStylePicker } from './WorkspaceStyle';
import { AtAGlance, PrintReadings } from './AtAGlance';
import { WorkspaceCamera } from './WorkspaceCamera';
import { slotColor, workspaceSlots, type StockAlerts } from './workspaceSlots';
import type { WorkspaceAmsActions } from './AmsManagement';
import { FilamentHeader, FilamentPanel } from './FilamentPanel';
import { WorkspaceDialog } from './WorkspaceDialog';
import { WorkspaceGrid } from './WorkspaceGrid';
import { CompactThermal } from './CompactThermal';
import { FanControls, HeaterIcon } from './ThermalControls';
import { ThermalLayout, useHeaterReadings, type FanKey, type FanReading } from './thermalLayout';
import { LayerLines } from './LayerLines';
import { printColor } from './printColor';
import type { PlateFilament } from '../../types/plates';
import type { WorkspaceMode } from './WorkspaceNavigation';

export interface WorkspaceSelection extends WorkspaceMode {
  printers: Printer[];
  shortestFirst: boolean;
  canLocateSpools: boolean;
  stockAlerts?: StockAlerts;
}

interface WorkspaceProps {
  workspace: WorkspaceSelection;
  manageAms?: WorkspaceAmsActions;
  printer: Printer;
  status?: PrinterStatus;
  printFilaments?: PlateFilament[];
  stage: string;
  statusError: boolean;
  detectionAlert?: string;
  openDetection: () => void;
  session: string | null;
  name?: string | null;
  preview: ReactNode;
  plate: ReactNode;
  refill: ReactNode;
  fault?: string | null;
  expectedSlot?: string | null;
  soakLeft: number | null;
  next?: PrintQueueItem;
  singlePending?: PrintQueueItem;
  queueFallback: string;
  last?: Archive;
  reviewRequested: boolean;
  timeFormat: TimeFormat;
  units: AMSUnit[];
  activeTray?: number;
  fans: FanReading[];
  fanPresets: PresetTriple;
  fanPending: boolean;
  history: (kind: HeaterSensorKind, kinds: HeaterSensorKind[]) => void;
  changeFan: (fan: FanKey, speed: number) => void;
  changeSpeed: (mode: number) => void;
  togglePause: () => void;
  stop: () => void;
  skip: () => void;
  info: () => void;
  errors: () => void;
  upload: () => void;
  toggleLight: () => void;
  lightPending: boolean;
}

// Status messages can arrive several times between history samples. Redraw
// these one-hour trends only when the history changes.
const HeaterTrend = memo(function HeaterTrend({ points, end }: {
  points: HeaterHistoryPoint[]; end: number;
}) {
  const mode = useContext(ThermalLayout);
  const gradient = useId();
  return <div className="ws-trend" aria-hidden>
    <ResponsiveContainer width="100%" height="100%" initialDimension={{ width: 100, height: 32 }}>
      <AreaChart data={heaterSamples(points)} accessibilityLayer={false} margin={{ top: 3, bottom: 3, left: 1, right: 1 }}>
        {mode && <defs><linearGradient id={gradient} x1="0" y1="0" x2="0" y2="1">
          <stop stopColor="var(--ws-series)" stopOpacity=".22" />
          <stop offset="1" stopColor="var(--ws-series)" stopOpacity="0" />
        </linearGradient></defs>}
        <XAxis hide type="number" dataKey="time" domain={[end - 3_600_000, end]} allowDataOverflow />
        <YAxis hide domain={['dataMin - 7', 'dataMax + 7']} />
        <Area dataKey="value" stroke="var(--ws-series)" strokeWidth={1.6} strokeLinejoin="round"
          fill={mode ? `url(#${gradient})` : 'none'} fillOpacity={1} dot={false} isAnimationActive={false} />
      </AreaChart>
    </ResponsiveContainer>
  </div>;
});

function Temperatures({ printer, status, history }: Pick<WorkspaceProps, 'printer' | 'status' | 'history'>) {
  const { t } = useTranslation();
  const mode = useContext(ThermalLayout);
  const { heaters, kinds } = useHeaterReadings(status);
  const { data, dataUpdatedAt } = useQuery({
    queryKey: ['printer-sensor-history', printer.id, 1, kinds.join(',')],
    queryFn: () => api.getPrinterSensorHistory(printer.id, 1, kinds),
    enabled: !!kinds.length && mode !== 'strip', refetchInterval: 60000,
  });
  if (!kinds.length) return <div className="ws-empty">{t('workspace.noSensors')}</div>;
  return <div className="ws-sensors">
    {heaters.map(({ kind, label, active, value, target }) => {
      const points = data?.series?.find(s => s.sensor_kind === kind)?.data;
      const current = <b>{Math.round(value)}°C</b>;
      const goal = target != null && target > 0 ? Math.round(target) : null;
      const targetLabel = goal != null && t('workspace.target', { value: goal });
      return <button key={kind} data-heater={kind} aria-current={active || undefined}
        onClick={() => history(kind, kinds)} title={t('printers.heaterHistory.openLabel')}>
        <span>{mode === 'gauges' && <HeaterIcon kind={kind} />}{label}</span>
        {mode ? <span className="ws-heat-value">{current}{goal != null &&
          <small><span aria-hidden>/ {goal}°</span><span className="sr-only">{targetLabel}</span></small>}</span>
          : <>{current}{targetLabel && <small>{targetLabel}</small>}</>}
        {mode !== 'strip' && points && points.length > 1 && <HeaterTrend points={points} end={dataUpdatedAt} />}
      </button>;
    })}
  </div>;
}

function Cooling({ fans, enabled, changeFan, fanPresets }: Pick<WorkspaceProps, 'fans' | 'changeFan' | 'fanPresets'> & { enabled: boolean }) {
  const { t } = useTranslation();
  const mode = useContext(ThermalLayout);
  const [editing, setEditing] = useState<FanKey | null>(null);
  const target = enabled && fans.find(fan => fan.key === editing);
  useEffect(() => {
    if (!target) setEditing(null);
  }, [target]);
  if (!fans.length) return <div className="ws-empty">{t('workspace.noSensors')}</div>;
  return <div className="ws-fans">
    {fans.map(fan => <button key={fan.key} style={{ '--fan-speed': fan.value + '%' } as CSSProperties}
      onClick={() => setEditing(fan.key)} disabled={!enabled}
      aria-label={`${fan.value}% ${fan.label}`}
      aria-haspopup="dialog" title={t('printers.control.setFanSpeed', { fan: fan.label })}>
      <div className="ws-dial" data-running={fan.value > 0}>
        {(!mode || mode === 'gauges') && <><svg className="ws-dial-arc" viewBox="0 0 100 74" fill="none" aria-hidden>
          <path d="M10.1 67 A44 44 0 1 1 89.9 67" stroke="var(--ws-track)" />
          {fan.value > 0 && <path d="M10.1 67 A44 44 0 1 1 89.9 67" stroke="var(--ws-meter)"
            pathLength="100" strokeDasharray="100" strokeDashoffset={100 - Math.min(100, fan.value)} />}
        </svg><Fan aria-hidden /></>}
        <b>{fan.value}%</b>
      </div>
      <span>{mode ? fan.shortLabel : fan.label}</span>
      {(mode === 'side' || mode === 'strip') && <span className="ws-fan-meter" aria-hidden />}
    </button>)}
    {target && <WorkspaceDialog title={target.label} close={() => setEditing(null)} className="ws-fan-setting">
      <FanControls fan={target} presets={fanPresets} close={() => setEditing(null)}
        apply={speed => { changeFan(target.key, speed); setEditing(null); }} />
    </WorkspaceDialog>}
  </div>;
}

export function PrinterWorkspace(props: WorkspaceProps) {
  const { workspace, printer, status, stage, name, preview, fault, next, fans, units, activeTray, timeFormat } = props;
  const { t } = useTranslation();
  const { user, authEnabled, loading, hasPermission, hasAnyPermission } = useAuth();
  const canMake = import.meta.env.VITE_BAMBUDDY_WORKSHOP === '1' && !loading && authEnabled && user && hasPermission('printers:read') && hasPermission('library:upload');
  const [making, setMaking] = useState(false);
  const canReview = !loading && workspace.visible.includes('files') && hasPermission('queue:create')
    && hasAnyPermission('library:read_all', 'library:read_own');
  const prepared = useQuery({
    queryKey: ['prepared-prints', user?.id],
    queryFn: () => api.getPreparedPrints(),
    enabled: canReview,
    retry: false,
    staleTime: 0,
    gcTime: 0,
    refetchOnWindowFocus: true,
    // Older installations do not expose the optional handoff endpoint.
    refetchInterval: ({ state: { error, data } }) => {
      if (error instanceof ApiError && [401, 403, 404].includes(error.status)) return false;
      return canMake && !making && data?.length === 0 ? 60_000 : 20_000;
    },
  });
  const drafts = canReview && prepared.isSuccess && Array.isArray(prepared.data)
    ? prepared.data.filter(item => item.printer_id === printer.id) : [];
  const { mode, setMode } = useTheme();
  const followReel = useRef<() => void>(null);
  const { workspaceCamera } = useEmbeddedCameras();
  const [cameraSlot, setCameraSlot] = useState<HTMLDivElement | null>(null);
  const [monitorSlot, setMonitorSlot] = useState<HTMLDivElement | null>(null);
  const [glance, setGlance] = useState(false);
  const [customizing, setCustomizing] = useState(false);
  const [actions, setActions] = useState(false);
  useEffect(() => { setActions(false); }, [props.session]);
  const maintenance = printer.is_active === false;
  const online = !!status?.connected && !maintenance && !props.statusError;
  // The optional H2D drawing set is supplied separately.
  const h2d = printer.model === 'H2D' && import.meta.env.VITE_BAMBUDDY_H2D_DIAGRAM === '1';
  const control = online && hasPermission('printers:control');
  const camera = online && hasPermission('camera:view') && hasPermission('printers:read');
  const printing = online && (status.state === 'RUNNING' || status.state === 'PAUSE');
  const paused = printing && status.state === 'PAUSE';
  const expected = paused && props.expectedSlot
    ? props.expectedSlot + ' · ' + t('printers.expectedSlot.title') : undefined;
  const preheat = online && !printing && !props.plate ? status.queue_preheat : null;
  const drying = online && !printing && status.ams?.some(unit => unit.dry_time > 0 && !unit.dry_countdown_stalled);
  const minutes = status?.remaining_time;
  const percent = status?.progress == null ? null : Math.max(0, Math.min(100, Math.round(status.progress)));
  const warning = !!(fault || props.detectionAlert || paused || props.plate || props.refill || status?.state === 'FAILED');
  const ready = online && status.state === 'IDLE' && !status.stg_cur_name && !warning &&
    !status.queue_preheat && isPrinterCurrentlyDispatchable(status);
  const state = maintenance ? t('nav.maintenance') : props.statusError ? t('printers.connection.unavailable') :
    !status ? t('common.loading') : !online ? t('printers.status.offline') : paused ? t('printers.status.paused') :
    preheat ? preheatStageLabel(preheat, t) : status.state === 'FAILED' ? t('printers.status.failed') :
    props.plate ? t('printers.plateStatus.notCleared') : props.refill && !printing ? t('printers.plateChanger.empty') :
    drying ? t('printers.drying.active') : stage;
  // During a replacement the last active slot may be the one that ran out.
  // Show the firmware's request explicitly and never identify it as feeding.
  const { slots, active } = online ? workspaceSlots(units, status, expected ? undefined : activeTray, t)
    : { slots: [], active: undefined };
  const filament = printing && workspace.style === 'studio'
    ? printColor(props.printFilaments, status.ams_mapping, slots) ?? slotColor(active)
    : undefined;
  // One held job can explain an otherwise opaque "Waiting". Never promote a
  // staged or incompatible job to the automatic dispatch order.
  const queued = next ?? props.singlePending;
  const alternative = queued && queueAlternativeFor(queued, printer.model);
  const fleet = () => workspace.setActive(false);
  const preferences = <>
    <WorkspaceStylePicker style={workspace.style} setStyle={workspace.setStyle} />
    <label className="ws-config"><span>{t('settings.theme')}</span>
      <select value={mode} onChange={e => setMode(e.target.value as typeof mode)}>
        <option value="light">{t('settings.themeLight')}</option>
        <option value="dark">{t('settings.themeDark')}</option>
        <option value="system">{t('settings.themeSystem')}</option>
      </select>
    </label>
  </>;
  const readings = printing ? <PrintReadings name={name || status.subtask_name || status.current_print || state}
    status={status} timeFormat={timeFormat} /> : preheat && <PrintPreparation preheat={preheat}
      temperatures={status?.temperatures} soakLeft={props.soakLeft} />;
  const currentPrint = printing ? <div className="ws-job">
      {preview}
      {readings}
      <div className="ws-controls">
        <button className="ws-primary" disabled={!control} onClick={props.togglePause}>
          {paused ? <Play /> : <Pause />}{t(paused ? 'printers.resume' : 'printers.pause')}
        </button>
        <label title={t('printers.speed.title')}>
          <Gauge />{[null, '50%', '100%', '124%', '166%'][status.speed_level] ?? t('printers.speed.title')}<ChevronDown />
          <select aria-label={t('printers.speed.title')} disabled={!control} value={status.speed_level || ''}
            onChange={e => props.changeSpeed(Number(e.target.value))}>
            <option value="" disabled>{t('printers.speed.title')}</option>
            {['silent', 'standard', 'sport', 'ludicrous'].map((option, index) =>
              <option key={option} value={index + 1}>{t('printers.speed.' + option)}</option>)}
          </select>
        </label>
        <button aria-label={t('workspace.actions')} onClick={() => setActions(true)}><Ellipsis /></button>
      </div>
    </div> : preheat ? <div className="ws-preparing">{readings}</div> :
    <Standby printer={printer} heading={ready ? t(drafts.length ? 'printers.status.available' : 'printers.readyToPrint') : state} timeFormat={timeFormat}
      last={workspace.visible.includes('archives') ? props.last : undefined} reviewRequested={props.reviewRequested}
      browse={workspace.visible.includes('files')}
      upload={online && isPrinterCurrentlyDispatchable(status) && !status.stg_cur_name && !props.plate && !props.refill && !fault && !props.detectionAlert &&
        hasPermission('library:upload') && hasPermission('queue:create') ? props.upload : undefined}
      manage={!online && (status || maintenance || props.statusError) ? fleet : undefined} />;
  return <div className="ws-page" style={filament ? { '--ws-plastic': '#' + filament } as CSSProperties : undefined}>
    <header className="ws-heading">
      <div className="ws-brand"><WorkspaceMark /><span>Bambuddy</span></div>
      <img alt="" src={getPrinterImage(printer.model)} />
      {workspace.printers.length > 1 ?
        <select value={printer.id} aria-label={t('nav.printers')} onChange={e => workspace.selectPrinter(Number(e.target.value))}>
          {workspace.printers.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
        </select> : <h1><button title={printer.name} onClick={props.info}>{printer.name}</button></h1>}
      <span title={state} className={!online ? 'ws-muted' : warning ? 'ws-warning' : ''}>{state}</span>
      {canMake && <button type="button" className="ws-action make-trigger" aria-haspopup="dialog" onClick={() => setMaking(true)}>
        <PackagePlus aria-hidden />{t('workshop.make')}
      </button>}
      {online && <button className="ws-glance-trigger" aria-label={t('workspace.glance')} title={t('workspace.glance')}
        onClick={() => setGlance(true)}><Scan /><span>{t('workspace.glance')}</span></button>}
      <button className="ws-customize" aria-label={t('workspace.customize')} onClick={() => setCustomizing(true)}>
        <SlidersHorizontal /><span>{t('workspace.customize')}</span>
      </button>
    </header>
    {online && fault && <button className="ws-fault" onClick={props.errors}><AlertTriangle />{fault}<ChevronRight /></button>}
    {expected && <p role="status" className="ws-fault"><Box />{expected}</p>}
    {online && props.detectionAlert && <button className="ws-fault" onClick={props.openDetection}>
      <ScanEye />{props.detectionAlert}<ChevronRight />
    </button>}
    {(props.plate || props.refill) && <div className="ws-plate">{props.plate}{props.refill}</div>}
    {canMake && <Workshop key={user.id + ':' + printer.id} open={making} setOpen={setMaking} printer={printer}
      userId={user.id} active={drafts} canReview={canReview} timeFormat={timeFormat}
      canRead={workspace.visible.includes('files') && hasAnyPermission('library:read_all', 'library:read_own')}
      archives={workspace.visible.includes('archives') && hasAnyPermission('archives:read', 'archives:read_all', 'archives:read_own')} />}
    {camera && <WorkspaceCamera controller={workspaceCamera} printer={printer} slot={cameraSlot} monitor={monitorSlot} enabled={control}
      light={status?.chamber_light} lightPending={props.lightPending} toggleLight={props.toggleLight} />}
    <WorkspaceGrid workspaceStyle={workspace.style} printing={printing} preferenceKey={workspace.preferenceKey} customizing={customizing} close={() => setCustomizing(false)}
      supportsDiagram={h2d}
      compactThermal={online && <CompactThermal key={printer.id + ':' + props.session} printerId={printer.id} h2d={h2d}
        status={status} fans={fans} enabled={control && !props.fanPending} fanPresets={props.fanPresets}
        changeFan={props.changeFan} history={props.history} />}
      preferences={preferences} footer={<button className="ws-action ws-fleet" onClick={fleet}>
        <PrinterIcon />{t('workspace.fleet')}
      </button>} panels={{
        print: { title: printing ? t('workspace.print') : preheat ? state : t('workspace.title'), body: currentPrint,
          decoration: workspace.style === 'studio' && <LayerLines printing={printing} finished={online && status.state === 'FINISH'} />,
          summary: printing ? [percent == null ? null : percent + '%', minutes && minutes > 0 ? formatDuration(minutes * 60) : null].filter(Boolean).join(' · ') || state : state },
        camera: camera ? { title: t('workspace.camera'), body: <div className="ws-stream" ref={setCameraSlot} /> } : null,
        prepared: drafts.length ? {
          title: t('printers.readyToPrint'),
          body: <PreparedPrints items={drafts} />,
          summary: drafts.length > 1 ? drafts.length : drafts[0].title,
        } : null,
        filament: online ? { title: t('nav.inventory'),
          headerAction: <FilamentHeader follow={() => followReel.current?.()} active={active} running={status.state === 'RUNNING'}
            inventory={workspace.canLocateSpools && workspace.visible.includes('inventory')} />,
          body: <FilamentPanel followRef={followReel} key={workspace.preferenceKey + printer.id} preferenceKey={workspace.preferenceKey}
            manageAms={props.manageAms} printerId={printer.id} slots={slots} active={active}
            alerts={workspace.stockAlerts} expectedId={expected ? status.expected_tray : null} />,
          summary: active && [active.label, active.tray?.tray_type].filter(Boolean).join(' · ') } : null,
        temperatures: online ? { title: t('workspace.temperatures'), body: <Temperatures {...props} />,
          summary: status.temperatures && Object.values({
            nozzle: status.temperatures.nozzle, second: status.temperatures.nozzle_2,
            bed: status.temperatures.bed, chamber: status.temperatures.chamber,
          }).filter(n => n != null).map(n => Math.round(n!) + '°').join(' · ') } : null,
        cooling: online && fans.length ? { title: t('printers.airduct.cooling'),
          body: <Cooling key={props.session} {...props} enabled={control && !props.fanPending} />,
          summary: fans.map(fan => fan.value + '%').join(' · ') } : null,
        queue: workspace.visible.includes('queue') ? {
          title: t(queued && !next ? 'queue.title' : 'workspace.next'),
          body: <UpNext item={queued} automatic={!!next} timeFormat={timeFormat} alternative={alternative} fallback={props.queueFallback} />,
          summary: queued ? alternative?.filename ?? queueItemDisplayName(queued) : props.queueFallback,
        } : null,
      }} />
    {glance && <AtAGlance title={printer.name} printerId={printer.id} state={ready ? t('printers.readyToPrint') : state}
      stockAlerts={workspace.stockAlerts}
      camera={camera && <div className="ws-stream" ref={setMonitorSlot} />} readings={readings} status={online ? status : undefined}
      active={active} warning={warning || !online} alerts={online ? [expected, fault, props.detectionAlert] : []}
      fans={fans} close={() => setGlance(false)} />}
    {actions && printing && <WorkspaceDialog title={t('workspace.actions')} close={() => setActions(false)}>
      <button className="ws-action" onClick={() => { setActions(false); props.info(); }}><Info />{t('printers.printerInformation')}</button>
      <button className="ws-action" disabled={!control || status.printable_objects_count === 1}
        onClick={() => { setActions(false); props.skip(); }}><Box />{t('printers.skipObjects.tooltip')}</button>
      <button className="ws-action ws-stop" disabled={!control} onClick={() => { setActions(false); props.stop(); }}><Square />{t('printers.stop')}</button>
    </WorkspaceDialog>}
  </div>;
}
