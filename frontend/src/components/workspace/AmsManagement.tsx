import { useRef, useState, type ReactNode } from 'react';
import { flushSync } from 'react-dom';
import { ChevronRight, Flame } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { AMSUnit } from '../../api/client';
import { formatSlotLabel, isAmsHtUnit } from '../../utils/amsHelpers';
import type { DryerTile } from '../DryingPopoverParts';
import { WorkspaceDialog } from './WorkspaceDialog';
import './amsManagement.css';

export interface WorkspaceAmsSlot extends DryerTile {
  tagged: boolean;
  unassign?: { key: string; run: () => void };
}

export type WorkspaceAmsActions = (unit: AMSUnit) => {
  slots: WorkspaceAmsSlot[];
  inventoryNotice?: string;
  dryer?: {
    disabledReason?: string;
    open: (anchor: HTMLElement, keyboard: boolean) => void;
    schedules: ReactNode;
  };
};

function SlotRow({ unit, slot, close }: { unit: AMSUnit; slot: WorkspaceAmsSlot; close: () => void }) {
  const { t } = useTranslation();
  const [confirming, setConfirming] = useState(false);
  const id = formatSlotLabel(unit.id, slot.slot, isAmsHtUnit(unit.id), false, unit.ams_type);
  const color = slot.colorHex?.replace(/^#/, '').slice(0, 6);
  const name = slot.label || (slot.emptyKind === 'physical' ? t('ams.emptySlot') : t('slice.loadedSpools.unknownSpool'));
  return <li>
    <div className="ws-ams-slot">
      <code>{id}</code>
      <i aria-hidden style={{ backgroundColor: color ? '#' + color : undefined }} />
      <span>{name}
        {slot.notLoaded && <span> · {t('inventory.assigned')}</span>}
      </span>
      {slot.tagged ? <span className="ws-ams-tag">RFID</span> : slot.onAssign ? (
        <button aria-label={t('inventory.assignSpool') + ' · ' + id}
          onClick={() => { flushSync(close); slot.onAssign?.(); }}>{t('inventory.assignSpool')}</button>
      ) : slot.unassign && !confirming && (
        <button className="ws-ams-remove" aria-label={t('inventory.unassignSpool') + ' · ' + id}
          onClick={() => setConfirming(true)}>{t('inventory.unassignSpool')}</button>
      )}
    </div>
    {confirming && slot.unassign && <div className="ws-ams-confirm">
      <span>{t('inventory.unassignSpool')} {id}?</span>
      <button onClick={() => setConfirming(false)}>{t('common.cancel')}</button>
      <button onClick={() => { setConfirming(false); slot.unassign?.run(); }}>{t('common.confirm')}</button>
    </div>}
  </li>;
}

export function AmsManagement({ unit, name, actions }: { unit: AMSUnit; name: string; actions?: WorkspaceAmsActions }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const anchor = useRef<HTMLButtonElement>(null);
  if (!actions) return <strong>{name}</strong>;
  const details = open ? actions(unit) : null;
  const dryer = details?.dryer;
  const close = () => setOpen(false);
  return <>
    <button className="ws-ams-name" ref={anchor} aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen(true)}>
      <strong>{name}</strong><ChevronRight aria-hidden />
    </button>
    {details && <WorkspaceDialog title={name} close={close} className="ws-ams-manager">
      {dryer && <>
        <button className="ws-ams-dry" disabled={!!dryer.disabledReason} onClick={event => {
          // Hand focus and positioning to the existing dryer controls using the
          // persistent enclosure name. The native dialog must leave the top layer.
          flushSync(close);
          if (anchor.current) dryer.open(anchor.current, event.detail === 0);
        }}>
          <Flame aria-hidden />{unit.dry_time > 0 ? t('printers.drying.statusTitle') : t('printers.drying.start')}
          <ChevronRight aria-hidden />
        </button>
        {dryer.disabledReason && <p>{dryer.disabledReason}</p>}
        {dryer.schedules}
      </>}
      {details.inventoryNotice && <p>{details.inventoryNotice}</p>}
      <ul>{details.slots.map(slot => <SlotRow key={slot.slot + ':' + (slot.unassign?.key ?? '')}
        unit={unit} slot={slot} close={close} />)}</ul>
    </WorkspaceDialog>}
  </>;
}
