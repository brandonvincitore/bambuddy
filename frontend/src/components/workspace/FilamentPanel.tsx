import { useEffect, useImperativeHandle, useLayoutEffect, useRef, useState, type CSSProperties, type Ref } from 'react';
import { AlertTriangle, ChevronRight, Disc3, X } from 'lucide-react';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { AmsManagement, type WorkspaceAmsActions } from './AmsManagement';
import { AmsClimate } from './AmsClimate';
import { useClimatePreferences } from './useClimate';
import { revealReel, useReelPopover } from './useReelPopover';
import { usePrinterInventory } from './usePrinterInventory';
import { getEmptySlotKind } from '../../utils/amsHelpers';
import { formatDuration } from '../../utils/date';
import { getColorName, resolveSpoolColorName } from '../../utils/colors';
import { Reel } from './Reel';
import { amsModel, slotColor, slotDetails, type StockAlerts, type WorkspaceSlot } from './workspaceSlots';
import './filament.css';

export function FilamentHeader({ active, running, inventory, follow }: {
  active?: WorkspaceSlot; running: boolean; inventory: boolean; follow: () => void;
}) {
  const { t } = useTranslation();
  return <>
    {active && <button type="button" className="ws-feed-state" onClick={follow}
      aria-label={t('workspace.follow') + ' ' + active.label} title={t('workspace.follow') + ' ' + active.label}
      aria-description={t(running ? 'workspace.feeding' : 'workspace.loaded')}>
      <b>{active.label}</b><span>{t(running ? 'workspace.feeding' : 'workspace.loaded')}</span>
    </button>}
    {inventory && <Link className="ws-installed" to="/inventory?installation=installed"
      aria-label={t('inventory.installedSpools') + ' · ' + t('nav.inventory')}>
      <span>{t('inventory.installedSpools')}</span><ChevronRight />
    </Link>}
  </>;
}

export function FilamentPanel({ printerId, slots, active, expectedId, alerts, preferenceKey, manageAms, followRef }: {
  followRef: Ref<() => void>;
  preferenceKey: string; manageAms?: WorkspaceAmsActions;
  printerId: number; slots: WorkspaceSlot[]; active?: WorkspaceSlot; expectedId?: number | null; alerts?: StockAlerts;
}) {
  const { t } = useTranslation();
  const [selected, setSelected] = useState<number>();
  const preferences = useClimatePreferences(preferenceKey);
  const strip = useRef<HTMLDivElement>(null);
  const { data } = usePrinterInventory(printerId);
  const inspected = slots.find(s => s.id === selected);
  const expected = slots.find(s => s.id === expectedId);
  const focusId = inspected?.id ?? expected?.id ?? active?.id;
  const lastActive = useRef(active?.id);

  // Tapping the active spool also opens its color. Resume following when
  // it changes, a pinned slot starts feeding, or a unit disappears.
  useEffect(() => {
    const previous = lastActive.current;
    lastActive.current = active?.id;
    if (selected != null && (!inspected || (previous !== active?.id &&
      (previous === selected || selected === active?.id)))) setSelected(undefined);
  }, [selected, inspected, active?.id]);
  useEffect(() => { setSelected(undefined); }, [expectedId]);

  useLayoutEffect(() => {
    revealReel(strip.current, '[aria-pressed=true]');
  }, [active?.id, expected?.id, slots.length]);

  const popover = useReelPopover(strip, inspected?.id, setSelected);
  useImperativeHandle(followRef, () => () => {
    setSelected(undefined);
    revealReel(strip.current, '[aria-current=true]')?.focus({ preventScroll: true });
  }, []);

  if (!slots.length) return <div className="ws-empty">{t('workspace.noFilament')}</div>;
  const groups = new Map<number | 'external', WorkspaceSlot[]>();
  for (const slot of slots) {
    const key = slot.unit?.id ?? 'external';
    const group = groups.get(key);
    if (group) group.push(slot);
    else groups.set(key, [slot]);
  }

  const details = inspected && slotDetails(inspected, data, alerts);
  const tray = inspected?.tray;
  const spool = details?.spool;
  const fullType = tray?.tray_sub_brands || (spool && [spool.material, spool.subtype].filter(Boolean).join(' ')) || tray?.tray_type;
  const rgba = slotColor(inspected) ? tray?.tray_color : spool?.rgba;
  const hex = rgba?.match(/^#?([a-f0-9]{6})(?:[a-f0-9]{2})?$/i)?.[1];
  const colorName = resolveSpoolColorName(spool?.color_name ?? null, null)
    ?? (hex && rgba && getColorName(rgba, tray?.tray_sub_brands, tray?.tray_info_idx));
  const fallback = (s: WorkspaceSlot) => getEmptySlotKind(s.tray) === 'physical' ? t('ams.empty') : t('common.unknown');

  return <div className="ws-stock" onKeyDown={e => {
    if (e.key === 'Escape' && inspected && !(e.target as HTMLElement).closest('dialog')) { e.stopPropagation(); popover.close(); }
  }}>
    <div className="ws-reels" ref={strip}>
      {Array.from(groups, ([id, group]) => {
        const unit = group[0].unit;
        const name = unit ? amsModel(unit) : t('printers.external');
        return <div key={id} role="group" aria-label={name} className="ws-bay"
          style={{ '--ws-slots': group.length } as CSSProperties}>
          <div className="ws-bay-heading">
            {unit ? <>
              <AmsManagement unit={unit} name={name} actions={manageAms} />
              <AmsClimate printerId={printerId} unit={unit} name={name} slots={group}
                inventory={data} assignments={alerts?.assignments} preferences={preferences} />
              {unit.dry_time > 0 && !unit.dry_countdown_stalled && <small>
                {t('printers.drying.active')} · {t('printers.drying.timeRemaining', { time: formatDuration(unit.dry_time * 60) })}
              </small>}
            </> : <strong>{name}</strong>}
          </div>
          <div className="ws-bay-slots">
            {group.map(s => {
              const { remaining, lowStock, spool, notLoaded } = slotDetails(s, data, alerts);
              const color = slotColor(s) ?? (notLoaded ? spool?.rgba?.match(/^#?([a-f0-9]{6})/i)?.[1] : undefined);
              const material = s.tray?.tray_type || spool?.material || fallback(s);
              const variant = s.tray?.tray_sub_brands || [spool?.material, spool?.subtype].filter(Boolean).join(' ');
              const suffix = variant.startsWith(material + ' ') ? variant.slice(material.length) : '';
              const warning = lowStock && t('inventory.lowStock');
              const label = [s.label, material, expected?.id === s.id && t('printers.expectedSlot.title')].filter(Boolean).join(' ');
              return <button key={s.id} type="button" aria-label={label}
                aria-description={[notLoaded && t('printers.drying.notLoaded'), remaining && t('workspace.left', { value: remaining }), warning].filter(Boolean).join(' · ') || undefined}
                aria-pressed={focusId === s.id} aria-expanded={inspected?.id === s.id}
                aria-controls={inspected?.id === s.id ? popover.id : undefined} aria-current={active?.id === s.id || undefined}
                data-expected={expected?.id === s.id || undefined}
                onClick={() => setSelected(s.id === selected ? undefined : s.id)}
                title={inspected ? undefined : [s.label, s.tray?.tray_sub_brands || material, remaining, warning].filter(Boolean).join(' · ')}>
                <span className="ws-reel-art">
                  {color ? <Reel color={color} /> : <Disc3 aria-hidden />}
                  {s.label !== name && <span className="ws-slot-name">{s.label}</span>}
                </span>
                <span className="ws-reel-material">{material}{suffix && <span>{suffix}</span>}</span>
                <small data-low={lowStock || undefined}>{lowStock && <AlertTriangle aria-hidden />}{notLoaded ? t('printers.drying.notLoaded') : remaining}</small>
              </button>;
            })}
          </div>
        </div>;
      })}
    </div>
    {inspected && <div className="ws-reel-detail" ref={popover.card} id={popover.id}>
      <div role="status" aria-atomic="true">
        {hex && <i aria-hidden style={{ backgroundColor: '#' + hex }} />}
        <div className="ws-reel-copy">
          <div><b>{inspected.label}</b><strong>{fullType || fallback(inspected)}</strong></div>
          {(colorName || hex) && <div>{colorName && <span>{colorName}</span>}{hex && <code>#{hex.toUpperCase()}</code>}</div>}
          {details?.lowStock && <span className="ws-attention">{t('inventory.lowStock')}</span>}
        </div>
      </div>
      <button type="button" onClick={popover.close} aria-label={t('common.close')}><X aria-hidden /></button>
    </div>}
  </div>;
}
