import type { AMSUnit, AMSTray, InventoryRemainResponse, PrinterStatus, SpoolAssignment } from '../../api/client';
import { isLowStock } from '../../utils/lowStock';
import { amsUnitSlotCount, formatSlotLabel, getEmptySlotKind, getGlobalTrayId, inventoryFillOverAms, rackExternalLabel, trayForSlot } from '../../utils/amsHelpers';
import { AmsType, trayLayoutOf, unitAmsType } from '../../utils/trayIds';

export interface WorkspaceSlot {
  id: number;
  label: string;
  tray?: AMSTray;
  unit?: AMSUnit;
}

export interface StockAlerts {
  assignments: SpoolAssignment[];
  threshold: number;
}

// Keep picker, collapsed panel, palette and read-only monitor in agreement
// about which physical slot is feeding the selected printer.
export function workspaceSlots(units: AMSUnit[], status: PrinterStatus, activeTray: number | undefined,
  t: (key: string) => string) {
  const slots: WorkspaceSlot[] = units.flatMap(unit => {
    const count = amsUnitSlotCount(unit);
    return Array.from({ length: count }, (_, index) => ({
      id: getGlobalTrayId(unit.id, index, false, unit.ams_type),
      label: unit.id === 6 ? String(index + 1) : formatSlotLabel(unit.id, index, count === 1, false, unit.ams_type),
      tray: trayForSlot(unit.tray, index), unit,
    }));
  });
  const external = status.vt_tray ?? [];
  const { rack } = trayLayoutOf(units, external);
  for (const tray of external) {
    if (!tray.tray_type && !tray.exists && slots.length) continue;
    slots.push({ id: tray.id, tray, label: rack ? rackExternalLabel(tray.id)
      : external.length > 1 ? t(tray.id === 254 ? 'printers.extL' : 'printers.extR') : t('printers.external') });
  }
  const current = !rack && external.length > 1 && activeTray === 254 && status.active_extruder === 0 ? 255 : activeTray;
  const active = slots.find(s => s.id === current && s.tray && getEmptySlotKind(s.tray) !== 'physical');
  return { slots, active };
}

// A regular AMS, a Lite and a 2 Pro can all have four slots. Use
// the reported hardware, never the number of currently occupied trays.
export function amsModel(unit: AMSUnit): string {
  const type = unitAmsType(unit.id, unit.ams_type);
  const module = unit.module_type?.toLowerCase();
  if (unit.is_ams_ht || module === 'n3s' || type === AmsType.N3S) return 'AMS HT';
  if (module === 'n3f' || type === AmsType.N3F) return 'AMS 2 Pro';
  if (module === 'n10a' || type === AmsType.ZMULTI_A) return 'AMS 3H';
  if (module === 'n11a' || type === AmsType.ZMULTI_B) return 'AMS 3P';
  if (module === 'ams_f1' || unit.id === 6 || type === AmsType.AMS_LITE || type === AmsType.AMS_LITE_MIXED) return 'AMS Lite';
  return 'AMS';
}

export function slotColor(slot?: WorkspaceSlot): string | undefined {
  const color = slot?.tray?.tray_color?.replace(/^#/, '').slice(0, 6);
  return slot?.tray?.tray_type && color && /^[\da-f]{6}$/i.test(color) ? color : undefined;
}

// The unit can report that a spool is present without recognizing its
// material. An assignment is also useful when the spool has no known weight
// and is omitted from inventory-remain. Never populate a known empty slot.
export function enclosureSpool(slot: WorkspaceSlot, stock?: InventoryRemainResponse, assignments?: SpoolAssignment[]) {
  const { unit, tray } = slot;
  if (!tray || tray.exists === false || getEmptySlotKind(tray) === 'physical') return;
  const binding = stock?.slot_materials?.find(s => s.global_tray_id === slot.id)?.spool;
  if (binding) return binding;
  const assigned = assignments?.find(a => a.ams_id === unit?.id && a.tray_id === tray.id);
  if (!assigned?.pending_config && !assigned?.spool?.archived_at) return assigned?.spool ?? undefined;
}

// slot_materials includes external spools and intentionally omits invalid
// weights. The older scheduler map only covers loaded slots and can contain
// a zero for an unknown weight. Neither is proof that the tray is occupied.
export function slotDetails(slot: WorkspaceSlot, stock?: InventoryRemainResponse, alerts?: StockAlerts) {
  const tray = slot.tray;
  if (!tray?.tray_type) {
    const spool = slot.unit && enclosureSpool(slot, stock, alerts?.assignments);
    return spool?.material ? { spool, notLoaded: true } : {};
  }
  const binding = stock?.slot_materials?.find(item => item.global_tray_id === slot.id);
  const legacy = stock?.inventory_remain_g?.[slot.id];
  const grams = binding?.remaining_g ?? (!stock?.slot_materials || (legacy != null && legacy > 0) ? legacy : undefined);
  const measured = inventoryFillOverAms(grams, tray);
  const percent = tray.remain;
  const remaining = measured != null && Number.isFinite(measured) && measured >= 0
    ? Math.round(measured) + ' g' : percent != null && percent >= 0 && percent <= 100 ? percent + '%' : null;
  // While a spool swap is propagating, don't apply the previous assignment's
  // capacity or threshold to the new reading. Also avoid warning on a stale
  // inventory zero when the tagged reel reports a positive fill.
  const assignment = binding && alerts?.assignments.find(
    item => item.ams_id === binding.ams_id && item.tray_id === binding.tray_id);
  const spool = assignment?.spool;
  const lowStock = !!(alerts && measured != null && spool && !spool.archived_at && !assignment.pending_config &&
    Math.round(Math.max(0, spool.label_weight - spool.weight_used)) === Math.round(measured) &&
    isLowStock(spool, alerts.threshold));
  return { remaining, spool: binding?.spool, lowStock };
}
