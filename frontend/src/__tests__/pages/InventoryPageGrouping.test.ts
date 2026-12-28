import { describe, it, expect } from 'vitest';
import type { InventorySpool } from '../../api/client';
import { computeDisplayItems } from '../../pages/InventoryPage';
import { aggregateGroupSpool } from '../../utils/inventoryGrouping';

function makeSpool(overrides: Partial<InventorySpool> & { id: number }): InventorySpool {
  return {
    material: 'PLA',
    subtype: 'Basic',
    brand: 'Polymaker',
    color_name: 'Red',
    rgba: 'FF0000FF',
    extra_colors: null,
    effect_type: null,
    label_weight: 1000,
    core_weight: 250,
    core_weight_catalog_id: null,
    weight_used: 0,
    slicer_filament: null,
    slicer_filament_name: null,
    nozzle_temp_min: null,
    nozzle_temp_max: null,
    note: null,
    added_full: null,
    last_used: null,
    encode_time: null,
    tag_uid: null,
    tray_uuid: null,
    data_origin: null,
    tag_type: null,
    archived_at: null,
    created_at: '2025-01-01T00:00:00Z',
    updated_at: '2025-01-01T00:00:00Z',
    k_profiles: [],
    cost_per_kg: null,
    ...overrides,
  };
}

describe('group identity', () => {
  it.each<[string, Partial<InventorySpool>]>([
    ['material', { material: 'PETG' }],
    ['subtype', { subtype: 'Matte' }],
    ['brand', { brand: 'Bambu Lab' }],
    ['colour name', { color_name: 'Blue' }],
    ['colour value', { rgba: '0000FFFF' }],
    ['label weight', { label_weight: 500 }],
    ['drying date (#2863)', { last_dried_at: '2026-10-06T12:30:00' }],
    ['effect type (#1154)', { effect_type: 'sparkle' }],
  ])('keeps spools with a different %s separate', (_field, overrides) => {
    const spools = [makeSpool({ id: 1 }), makeSpool({ id: 2, ...overrides })];
    expect(computeDisplayItems(spools, {}, true)).toEqual(
      spools.map((spool) => ({ type: 'single', spool })),
    );
  });

  it('groups identical multi-colour spools but separates different gradient stops (#1154)', () => {
    const common = { extra_colors: 'ff0000,00ff00', effect_type: 'multicolor' };
    const a = makeSpool({ id: 1, ...common });
    const b = makeSpool({ id: 2, ...common });
    const c = makeSpool({ id: 3, ...common, extra_colors: 'ff0000,0000ff' });
    expect(computeDisplayItems([a, b, c], {}, true)).toEqual([
      expect.objectContaining({ type: 'group', spools: [a, b] }),
      { type: 'single', spool: c },
    ]);
  });

  it('groups null and empty subtypes together', () => {
    const a = makeSpool({ id: 1, subtype: null });
    const b = makeSpool({ id: 2, subtype: '' });
    expect(computeDisplayItems([a, b], {}, true)).toEqual([
      expect.objectContaining({ type: 'group', spools: [a, b] }),
    ]);
  });
});

describe('computeDisplayItems', () => {
  it('keeps identical spools separate when grouping is off', () => {
    const spools = [makeSpool({ id: 1 }), makeSpool({ id: 2 })];
    expect(computeDisplayItems(spools, {}, false)).toEqual(
      spools.map((spool) => ({ type: 'single', spool })),
    );
  });

  it('groups identical unused unassigned spools', () => {
    const spools = [
      makeSpool({ id: 1 }),
      makeSpool({ id: 2 }),
      makeSpool({ id: 3 }),
    ];
    const items = computeDisplayItems(spools, {}, true);
    expect(items).toHaveLength(1);
    expect(items[0].type).toBe('group');
    if (items[0].type === 'group') {
      expect(items[0].spools).toHaveLength(3);
      expect(items[0].representative.id).toBe(1);
    }
  });

  it('does not group spools with different properties', () => {
    const spools = [
      makeSpool({ id: 1, material: 'PLA' }),
      makeSpool({ id: 2, material: 'PETG' }),
      makeSpool({ id: 3, material: 'ABS' }),
    ];
    const items = computeDisplayItems(spools, {}, true);
    expect(items).toHaveLength(3);
    expect(items.every((i) => i.type === 'single')).toBe(true);
  });

  it('excludes used spools from groups', () => {
    const spools = [
      makeSpool({ id: 1, weight_used: 0 }),
      makeSpool({ id: 2, weight_used: 100 }), // used
      makeSpool({ id: 3, weight_used: 0 }),
    ];
    const items = computeDisplayItems(spools, {}, true);
    // 1 group (id:1, id:3) + 1 single (id:2)
    expect(items).toHaveLength(2);
    const group = items.find((i) => i.type === 'group');
    const single = items.find((i) => i.type === 'single');
    expect(group).toBeDefined();
    expect(single).toBeDefined();
    if (group?.type === 'group') {
      expect(group.spools).toHaveLength(2);
      expect(group.spools.map((s) => s.id).sort()).toEqual([1, 3]);
    }
    if (single?.type === 'single') {
      expect(single.spool.id).toBe(2);
    }
  });

  it('excludes assigned spools from groups', () => {
    const spools = [
      makeSpool({ id: 1 }),
      makeSpool({ id: 2 }), // assigned
      makeSpool({ id: 3 }),
    ];
    const assignmentMap = {
      2: {
        printer_id: 1,
        printer_name: 'P1S',
        ams_id: 0,
        tray_id: 0,
        ams_label: null,
      },
    };
    const items = computeDisplayItems(spools, assignmentMap, true);
    // 1 group (id:1, id:3) + 1 single (id:2)
    expect(items).toHaveLength(2);
    const group = items.find((i) => i.type === 'group');
    expect(group?.type).toBe('group');
    if (group?.type === 'group') {
      expect(group.spools.map((s) => s.id).sort()).toEqual([1, 3]);
    }
  });

  it('does not group a single spool', () => {
    const spools = [makeSpool({ id: 1 })];
    const items = computeDisplayItems(spools, {}, true);
    expect(items).toHaveLength(1);
    expect(items[0].type).toBe('single');
  });

  it('preserves order — group appears at first member position', () => {
    const spools = [
      makeSpool({ id: 1, material: 'PETG' }), // unique
      makeSpool({ id: 2, material: 'PLA' }),   // group member
      makeSpool({ id: 3, material: 'PLA' }),   // group member
      makeSpool({ id: 4, material: 'ABS' }),   // unique
    ];
    const items = computeDisplayItems(spools, {}, true);
    expect(items).toHaveLength(3);
    expect(items[0].type).toBe('single'); // PETG
    expect(items[1].type).toBe('group');  // PLA group at position of id:2
    expect(items[2].type).toBe('single'); // ABS
    if (items[1].type === 'group') {
      expect(items[1].spools.map((s) => s.id)).toEqual([2, 3]);
    }
  });

  it('handles mix of groupable and non-groupable spools', () => {
    const spools = [
      makeSpool({ id: 1, material: 'PLA' }),                    // groupable
      makeSpool({ id: 2, material: 'PLA', weight_used: 50 }),   // used → single
      makeSpool({ id: 3, material: 'PLA' }),                    // groupable
      makeSpool({ id: 4, material: 'PETG' }),                   // different → single
    ];
    const items = computeDisplayItems(spools, {}, true);
    // PLA group (id:1,3) + PLA used single (id:2) + PETG single (id:4)
    expect(items).toHaveLength(3);
  });

  it('returns all singles when no spools can be grouped', () => {
    const spools = [
      makeSpool({ id: 1, material: 'PLA', weight_used: 100 }),
      makeSpool({ id: 2, material: 'PETG', weight_used: 200 }),
    ];
    const items = computeDisplayItems(spools, {}, true);
    expect(items).toHaveLength(2);
    expect(items.every((i) => i.type === 'single')).toBe(true);
  });

  it('returns empty array for empty input', () => {
    const items = computeDisplayItems([], {}, true);
    expect(items).toHaveLength(0);
  });
});

describe('aggregateGroupSpool (#1368)', () => {
  it('carries no scale reading, so the header shows no weight check', () => {
    // The first member's reading against the group's summed weight was always
    // a mismatch, and Sync then re-synced only that member.
    const agg = aggregateGroupSpool([
      makeSpool({ id: 1, last_scale_weight: 1250, last_weighed_at: '2026-11-01T10:00:00Z' }),
      makeSpool({ id: 2, last_scale_weight: 1250, last_weighed_at: '2026-11-01T10:05:00Z' }),
    ]);
    expect(agg.last_scale_weight).toBeNull();
    expect(agg.last_weighed_at).toBeNull();
  });

  it('sums label_weight, weight_used and core_weight across members', () => {
    const agg = aggregateGroupSpool([
      makeSpool({ id: 1, label_weight: 1000, weight_used: 200, core_weight: 250 }),
      makeSpool({ id: 2, label_weight: 1000, weight_used: 50, core_weight: 250 }),
      makeSpool({ id: 3, label_weight: 1000, weight_used: 0, core_weight: 250 }),
    ]);
    expect(agg.label_weight).toBe(3000);
    expect(agg.weight_used).toBe(250);
    expect(agg.core_weight).toBe(750);
  });

  it('aggregate remaining equals the sum of per-member remaining', () => {
    const members = [
      makeSpool({ id: 1, label_weight: 1000, weight_used: 200 }), // 800
      makeSpool({ id: 2, label_weight: 1000, weight_used: 600 }), // 400
    ];
    const agg = aggregateGroupSpool(members);
    const perMember = members.reduce(
      (sum, s) => sum + Math.max(0, s.label_weight - s.weight_used),
      0,
    );
    expect(agg.label_weight - agg.weight_used).toBe(perMember);
    expect(agg.label_weight - agg.weight_used).toBe(1200);
  });

  it('carries identity fields from the first member', () => {
    const agg = aggregateGroupSpool([
      makeSpool({ id: 7, material: 'PETG', brand: 'Bambu Lab', color_name: 'Blue', rgba: '0000FFFF' }),
      makeSpool({ id: 8, material: 'PETG', brand: 'Bambu Lab', color_name: 'Blue', rgba: '0000FFFF' }),
    ]);
    expect(agg.id).toBe(7);
    expect(agg.material).toBe('PETG');
    expect(agg.brand).toBe('Bambu Lab');
    expect(agg.color_name).toBe('Blue');
  });

  it('returns a member equivalent for a single-element group', () => {
    const agg = aggregateGroupSpool([
      makeSpool({ id: 1, label_weight: 750, weight_used: 100, core_weight: 200 }),
    ]);
    expect(agg.label_weight).toBe(750);
    expect(agg.weight_used).toBe(100);
    expect(agg.core_weight).toBe(200);
  });
});
