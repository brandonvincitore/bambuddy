import { describe, expect, it } from 'vitest';
import type { AMSUnit, AMSTray, InventoryRemainResponse, PrinterStatus, SpoolAssignment } from '../../api/client';
import { amsModel, slotDetails, workspaceSlots, type WorkspaceSlot } from '../../components/workspace/workspaceSlots';
import { printSession } from '../../components/workspace/printSession';
import { heaterLabel } from '../../utils/heaterLabel';

function spool(id: number, tray: Partial<AMSTray> = {}): WorkspaceSlot {
  return { id, label: 'A1', tray: { id, tray_type: 'PLA', remain: 45, ...tray } as AMSTray };
}

function inventory(id: number, remaining: number): InventoryRemainResponse {
  return {
    inventory_remain_g: {},
    slot_materials: [{
      ams_id: 0, tray_id: 0, global_tray_id: id, remaining_g: remaining,
      material_key: 'PLA', extruder: 0,
      spool: { material: 'PLA', brand: 'Studio', subtype: 'Matte', color_name: 'Sand', rgba: 'C2C2C2FF' },
    }],
  };
}

describe('Personal printer readings', () => {
  it.each([
    [{ id: 0 }, 'AMS'],
    [{ id: 0, module_type: 'n3f' }, 'AMS 2 Pro'],
    [{ id: 1, ams_type: 3 }, 'AMS 2 Pro'],
    [{ id: 128 }, 'AMS HT'],
    [{ id: 6 }, 'AMS Lite'],
    [{ id: 32 }, 'AMS 3H'],
    [{ id: 33 }, 'AMS 3P'],
  ] as const)('recognizes %o from hardware metadata even with one tray reported', (unit, model) => {
    expect(amsModel({ ...unit, tray: [spool(0).tray!] } as AMSUnit)).toBe(model);
  });

  it('reads the bound weight and name even for an external spool omitted from scheduling', () => {
    const stock = inventory(255, 287.7);
    const external = [spool(254).tray!, spool(255).tray!];
    const { active } = workspaceSlots([], { vt_tray: external, active_extruder: 0 } as PrinterStatus, 254, key => key);
    expect(active?.id).toBe(255);
    const details = slotDetails(active!, stock);
    expect(details.remaining).toBe('288 g');
    expect(details.spool?.color_name).toBe('Sand');
  });

  it('treats an RFID reading as stronger evidence than an inventory zero', () => {
    const tagged = spool(0, { tag_uid: '0123456789abcdef' });
    expect(slotDetails(tagged, inventory(0, 0)).remaining).toBe('45%');
    expect(slotDetails(tagged, { inventory_remain_g: { 0: 0 }, slot_materials: [] }).remaining).toBe('45%');
    expect(slotDetails(spool(0, { remain: 100 }), inventory(0, 0)).remaining).toBe('0 g');
  });

  it('does not present retained assignments as live when the slot is empty', () => {
    const empty = spool(0, { exists: false, tray_type: '' });
    const units = [{ id: 0, tray: [empty.tray!] } as AMSUnit];
    expect(workspaceSlots(units, {} as PrinterStatus, 0, key => key).active).toBeUndefined();
    expect(slotDetails(empty, inventory(0, 352)).remaining).toBeUndefined();
    expect(slotDetails(spool(0, { remain: -1 }))).toMatchObject({ remaining: null });
  });

  it('only warns when the fresh slot weight agrees with a known local capacity and threshold', () => {
    const slot = spool(0);
    const bound = inventory(0, 50);
    const assignment = { ams_id: 0, tray_id: 0, spool: { label_weight: 250, weight_used: 200 } } as SpoolAssignment;
    const alerts = { threshold: 20, assignments: [assignment] };
    expect(slotDetails(slot, bound, alerts).lowStock).toBe(false); // exactly 20%
    assignment.spool!.low_stock_threshold_pct = 25;
    expect(slotDetails(slot, bound, alerts).lowStock).toBe(true);
    expect(slotDetails(slot, inventory(0, 172), alerts).lowStock).toBe(false);
    expect(slotDetails(slot, bound).lowStock).toBe(false);
    assignment.pending_config = true;
    expect(slotDetails(slot, bound, alerts).lowStock).toBe(false);
    assignment.pending_config = false;
    assignment.spool!.weight_used = 250;
    expect(slotDetails(spool(0, { tag_uid: '0123456789abcdef' }), inventory(0, 0), alerts).lowStock).toBe(false);
    assignment.spool!.label_weight = 0;
    expect(slotDetails(slot, inventory(0, 0), alerts).lowStock).toBe(false);
  });

  it('names the H2D nozzles by physical side without renaming a single nozzle', () => {
    const translate = (key: string) => key;
    expect(heaterLabel('nozzle', false, translate)).toBe('printers.temperatures.nozzle');
    expect(heaterLabel('nozzle', true, translate)).toBe('inventory.leftNozzle');
    expect(heaterLabel('nozzle_2', true, translate)).toBe('inventory.rightNozzle');
  });

  it('keeps confirmations tied to the same active job, plate and print state', () => {
    const job = { connected: true, state: 'RUNNING', current_archive_id: 3, current_plate_id: 1 } as PrinterStatus;
    const initial = printSession(job);
    expect(initial).toBeTruthy();
    expect(printSession({ ...job, progress: 87 })).toBe(initial);
    expect(printSession({ ...job, state: 'PAUSE' })).not.toBe(initial);
    expect(printSession({ ...job, current_plate_id: 2 })).not.toBe(initial);
    expect(printSession({ ...job, current_archive_id: 4 })).not.toBe(initial);
    expect(printSession({ ...job, state: 'FINISH' })).toBeNull();
    expect(printSession({ ...job, connected: false })).toBeNull();
  });
});
