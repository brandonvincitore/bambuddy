import { describe, expect, it } from 'vitest';
import type { AMSUnit, AMSTray, InventoryRemainResponse, SpoolAssignment } from '../../api/client';
import { climateMaterials, cycleHold, cycleRunning, over, strictest } from '../../components/workspace/climateTargets';
import type { WorkspaceSlot } from '../../components/workspace/workspaceSlots';

function slot(id: number, type: string | null, extra: Partial<AMSTray> = {}): WorkspaceSlot {
  return { id, label: 'A' + (id + 1), tray: { id, tray_type: type, ...extra } as AMSTray };
}

function inventory(brand = 'Bambu Lab'): InventoryRemainResponse {
  return {
    inventory_remain_g: {},
    slot_materials: [{
      ams_id: 0, tray_id: 0, global_tray_id: 0, material_key: 'PLA', extruder: 0, remaining_g: 550,
      spool: { material: 'PLA', brand, subtype: 'Basic', color_name: null, rgba: null },
    }],
  };
}

describe('AMS storage targets', () => {
  it('uses a verified product guide for the identified spool and groups its physical slots', () => {
    const materials = climateMaterials([
      slot(0, 'PLA'),
      slot(1, 'PLA', { tray_sub_brands: 'Bambu Lab PLA Basic' }),
    ], inventory());
    expect(materials).toHaveLength(1);
    expect(materials[0]).toMatchObject({
      slots: ['A1', 'A2'], name: 'PLA Basic',
      humidity: { source: 'guide', value: 20, exclusive: true },
      temperature: { source: 'setting', value: 28 },
    });
    expect(over(19.9, materials[0].humidity)).toBe(false);
    expect(over(20, materials[0].humidity)).toBe(true);
    expect(over(28, materials[0].temperature)).toBe(false);
    expect(over(28.1, materials[0].temperature)).toBe(true);
  });

  it('does not apply a Bambu product target to plain PLA or to another brand with the same name', () => {
    const materials = climateMaterials([
      slot(0, 'PLA'), slot(1, 'PLA'), slot(2, 'PLA', { tray_sub_brands: 'PLA Basic', tag_uid: '1234567890ABCDEF' }),
    ], inventory('Other'), { ams_humidity_good: 32, ams_temp_good: 26 });
    expect(materials).toHaveLength(3);
    expect(materials.map(m => m.humidity.value)).toEqual([32, 32, 20]);
    expect(materials[0].temperature).toEqual({ value: 26, source: 'setting' });
    expect(strictest(materials, 'humidity')?.limiting).toEqual([materials[2]]);
  });

  it('gives a strict guide priority over an inclusive setting at the same value, in either order', () => {
    const materials = climateMaterials([
      slot(0, 'PETG', { tray_sub_brands: 'PETG Basic', tag_uid: '1234567890ABCDEF' }), slot(1, 'TPU'),
    ], undefined, { ams_humidity_thresholds: '{"TPU":20}' });
    expect(over(20, materials[1].humidity)).toBe(false);
    for (const group of [materials, [...materials].reverse()]) {
      expect(strictest(group, 'humidity')?.limiting).toEqual([materials[0]]);
    }
  });

  it('resolves exact, family, nylon alias and default settings before selecting the strictest limit', () => {
    const materials = climateMaterials([
      slot(0, 'PA6-CF'), slot(1, 'PA12-GF'), slot(2, 'PLA-CF'), slot(3, 'PC'),
    ], undefined, { ams_humidity_thresholds: '{"pa6-cf":10,"PA":15,"PLA":24,"default":30}' });
    expect(materials.map(m => m.humidity.value)).toEqual([10, 15, 24, 30]);
    expect(strictest(materials, 'humidity')).toEqual({
      target: { value: 10, source: 'override' }, limiting: [materials[0]],
    });
  });

  it('picks the most sensitive spool independently for humidity and heat, including tied targets', () => {
    const slots = [slot(0, 'PLA'), slot(1, 'PETG', { tray_sub_brands: 'PETG HF', tag_uid: '1234567890ABCDEF' })];
    const settings = { ams_humidity_thresholds: '{"PETG":18}' };
    const [pla, petg] = climateMaterials(slots, inventory(), settings);
    const materials = climateMaterials(slots, inventory(), settings, {
      [pla.key]: { temperature: 23, humidity: 80 },
      [petg.key]: { temperature: 70, humidity: 14 },
    });
    expect(materials[0].humidity).toEqual(pla.humidity);
    expect(materials[1].temperature).toEqual(petg.temperature);
    expect(materials[1].original.humidity).toEqual({ value: 18, source: 'override' });
    expect(strictest(materials, 'humidity')).toEqual({
      target: { value: 14, source: 'personal' }, limiting: [materials[1]],
    });
    expect(strictest(materials, 'temperature')).toEqual({
      target: { value: 23, source: 'personal' }, limiting: [materials[0]],
    });
    expect(strictest([pla, petg], 'temperature')?.limiting).toEqual([pla, petg]);
  });

  it('ignores empty and unidentified positions and rejects a stale inventory material after a swap', () => {
    const empty = climateMaterials([
      slot(0, 'PLA', { exists: false }), slot(1, null, { exists: true }), { id: 2, label: 'A3' },
    ], inventory());
    expect(strictest(empty, 'humidity')).toBeUndefined();
    expect(strictest(empty, 'temperature')).toBeUndefined();
    const [swapped] = climateMaterials([slot(0, 'ABS')], inventory());
    expect(swapped.name).toBe('ABS');
    expect(swapped.humidity.source).toBe('setting');
    const [identified] = climateMaterials([slot(0, null, { exists: true })], inventory());
    expect(identified.name).toBe('PLA Basic');
  });

  it('does not infer a manufacturer from a generic or manually entered product name', () => {
    const materials = climateMaterials([
      slot(0, 'ABS', { tray_sub_brands: 'ABS' }),
      slot(1, 'PLA', { tray_sub_brands: 'PLA Basic' }),
    ], undefined);
    expect(materials.map(m => m.humidity.source)).toEqual(['setting', 'setting']);
  });

  it('includes manual assignments without usable weight only in occupied slots on the matching unit', () => {
    const unit = { id: 1 } as AMSUnit;
    const current = { ...slot(0, null, { state: 3 }), unit };
    const assignment = { ams_id: 1, tray_id: 0, spool: { material: 'PLA Matte', brand: 'BambuLab' } } as SpoolAssignment;
    const resolve = (s: WorkspaceSlot, row = assignment) => climateMaterials([s], undefined, {}, {}, [row]);
    expect(resolve(current)[0].humidity.source).toBe('guide');
    expect(resolve({ ...slot(0, 'PLA'), unit })[0].name).toBe('PLA Matte');
    expect(resolve({ ...slot(0, null, { state: 9 }), unit })).toHaveLength(0);
    expect(resolve(current, { ...assignment, pending_config: true })).toHaveLength(0);
    expect(resolve(current, { ...assignment, ams_id: 0 })).toHaveLength(0);
  });

  it('recovers from malformed settings without treating missing limits as zero', () => {
    for (const value of ['{', '[]', '{"PLA":null}', '{"PLA":-2}', '{"PLA":101}']) {
      const [material] = climateMaterials([slot(0, 'PLA')], undefined, { ams_humidity_thresholds: value });
      expect(material.humidity).toEqual({ source: 'setting', value: 40 });
    }
  });
});

describe('storage advice during AMS drying', () => {
  const now = Date.UTC(2026, 11, 12, 20);
  const ago = (minutes: number) => now - minutes * 60_000;
  const unit = (extra: Partial<AMSUnit>) => ({ dry_status: 0, dry_time: 0, temp: 28, ...extra } as AMSUnit);

  it.each([1, 2, 3])('pauses storage warnings in phase %i even after the countdown reaches zero', dry_status => {
    expect(cycleHold(unit({ dry_status }), 0, now, 28)).toBe(true);
  });

  it('respects live countdowns without masking a stalled unit or a dryer fault', () => {
    expect(cycleRunning(unit({ dry_time: 45 }))).toBe(true);
    for (const extra of [{ dry_countdown_stalled: true }, { dry_status: 5 }, { dry_status: 6 }]) {
      const dryer = unit({ ...extra, dry_time: 45, temp: 55 });
      expect(cycleRunning(dryer)).toBe(false);
      expect(cycleHold(dryer, ago(1), now, 28)).toBe(false);
    }
  });

  it('allows readings to settle, releases at normal temperature, and caps residual heat suppression', () => {
    const warm = unit({ temp: 33 });
    expect(cycleHold(unit({}), ago(10), now, 28)).toBe(true);
    expect(cycleHold(unit({}), ago(15), now, 28)).toBe(false);
    expect(cycleHold(warm, ago(30), now, 28)).toBe(true);
    expect(cycleHold(warm, ago(120), now, 28)).toBe(false);
    expect(cycleHold(warm, 0, now, 28)).toBe(false);
    expect(cycleHold(warm, ago(-1), now, 28)).toBe(false);
  });
});
