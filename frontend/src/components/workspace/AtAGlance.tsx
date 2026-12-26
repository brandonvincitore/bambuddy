import type { ReactNode } from 'react';
import { heaterLabel } from '../../utils/heaterLabel';
import { useTranslation } from 'react-i18next';
import { AlertTriangle, Box, Clock, Disc3, Fan, Flag, Layers, Thermometer } from 'lucide-react';
import type { PrinterStatus } from '../../api/client';
import { formatDuration, formatETA, type TimeFormat } from '../../utils/date';
import { WorkspaceDialog } from './WorkspaceDialog';
import { slotColor, slotDetails, type StockAlerts, type WorkspaceSlot } from './workspaceSlots';
import { usePrinterInventory } from './usePrinterInventory';
import './glance.css';

export function PrintReadings({ name, status, timeFormat }: {
  name: string; status: PrinterStatus; timeFormat: TimeFormat;
}) {
  const { t } = useTranslation();
  const minutes = status.remaining_time;
  const percent = status.progress == null ? null : Math.max(0, Math.min(100, Math.round(status.progress)));
  const layers = status.layer_num != null && !!status.total_layers;
  return <div className="ws-job-details" data-has-layers={layers}>
    <h2 title={name}>{name}</h2>
    <strong>{percent == null ? '—' : percent + '%'}</strong>
    <progress max={100} value={percent ?? undefined} aria-label={t('notification.printProgress.title')} />
    {layers && <span className="ws-layer-count"><Layers />
      {t('workspace.layer', { current: status.layer_num, total: status.total_layers })}
    </span>}
    {minutes != null && minutes > 0 && <div className="ws-times">
      <span><Clock />{t('workspace.left', { value: formatDuration(minutes * 60) })}</span>
      {status.state !== 'PAUSE' && <span><Flag />{formatETA(minutes, timeFormat, t)}</span>}
    </div>}
  </div>;
}

function ActiveSpool({ slot, printerId, stockAlerts }: { slot: WorkspaceSlot; printerId: number; stockAlerts?: StockAlerts }) {
  const { t } = useTranslation();
  const { data } = usePrinterInventory(printerId);
  const color = slotColor(slot);
  const { remaining: amount, lowStock } = slotDetails(slot, data, stockAlerts);
  return <div className="ws-glance-spool">
    <Disc3 />{slot.label}
    {color && <i style={{ backgroundColor: '#' + color }} />}
    <strong>{slot.tray?.tray_sub_brands || slot.tray?.tray_type}</strong>
    {amount && (lowStock ? <span className="ws-attention">{t('inventory.lowStock')} · {amount}</span>
      : <span>{t('workspace.left', { value: amount })}</span>)}
  </div>;
}

export function AtAGlance({ close, title, printerId, state, status, camera, readings, fans, active, warning, alerts, stockAlerts }: {
  close: () => void;
  title: string;
  printerId: number;
  state: string;
  status?: PrinterStatus;
  camera: ReactNode;
  readings: ReactNode;
  fans: { key: string; label: string; value: number }[];
  active?: WorkspaceSlot;
  stockAlerts?: StockAlerts;
  warning: boolean;
  alerts: (string | undefined | null)[];
}) {
  const { t } = useTranslation();
  const temperatures = status?.temperatures;
  const sensors = (['nozzle', 'nozzle_2', 'bed', 'chamber'] as const).filter(kind => temperatures?.[kind] != null);
  return <WorkspaceDialog title={title} close={close} className="ws-glance">
    <div className="ws-monitor" data-camera={!!camera}>
      <div className="ws-glance-main">
        <div className="ws-glance-summary">
          <p role="status" className={warning ? 'ws-attention' : undefined}>
            {warning ? <AlertTriangle /> : <Box />}{state}
          </p>
          {alerts.map((alert, index) => alert && <p role="alert" key={index} className="ws-attention">{alert}</p>)}
          {readings}
          {status && active && <ActiveSpool slot={active} printerId={printerId} stockAlerts={stockAlerts} />}
        </div>
        {camera}
      </div>
      {status && (sensors.length + fans.length > 0) && <div className="ws-glance-values">
        {sensors.length > 0 && <dl aria-label={t('workspace.temperatures')}>
          {sensors.map(kind => {
            const target = temperatures?.[`${kind}_target`];
            return <div key={kind}>
              <dt><Thermometer />{heaterLabel(kind, sensors.includes('nozzle_2'), t)}</dt>
              <dd>{Math.round(temperatures![kind]!)}°C</dd>
              {target != null && target > 0 && <dd>{t('workspace.target', { value: Math.round(target) })}</dd>}
            </div>;
          })}
        </dl>}
        {fans.length > 0 && <dl aria-label={t('printers.airduct.cooling')}>
          {fans.map(fan => <div key={fan.key}>
            <dt><Fan />{fan.label}</dt><dd>{fan.value}%</dd>
          </div>)}
        </dl>}
      </div>}
    </div>
  </WorkspaceDialog>;
}
