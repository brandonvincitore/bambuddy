import { describe, expect, it } from 'vitest';
import type { AMSTray } from '../../api/client';
import { printColor } from '../../components/workspace/printColor';

const slots = [
  { id: 0, label: 'A1', tray: { tray_type: 'PLA', tray_color: 'EEAA44FF' } as AMSTray },
  { id: 128, label: 'HT-A', tray: { tray_type: 'PETG', tray_color: '0386D9FF' } as AMSTray },
];

describe('Studio print color', () => {
  it('weights physical spool colors by the current plate’s grams, including sparse AMS-HT mappings', () => {
    const filaments = [
      { slot_id: 1, color: '#000000', used_grams: 4 },
      { slot_id: 3, color: '#FFFFFF', used_grams: 41 },
    ];
    expect(printColor(filaments, [0, -1, 128], slots)).toBe('0386d9');
    expect(printColor(filaments, [128, -1, 0], slots)).toBe('eeaa44');
  });

  it('combines matching colors across slots and falls back to the slicer when a tray is unknown', () => {
    const filaments = [
      { slot_id: 1, color: '#ffffff', used_grams: 30 },
      { slot_id: 2, color: '#eeaa44', used_grams: 20 },
      { slot_id: 3, color: 'EEAA44FF', used_grams: 20 },
    ];
    expect(printColor(filaments, undefined, slots)).toBe('eeaa44');
    expect(printColor(filaments, [-1, 0, 3], slots)).toBe('eeaa44');
  });

  it('leaves the live fallback available when there is no usable plate estimate', () => {
    expect(printColor(undefined, [0], slots)).toBeUndefined();
    expect(printColor([
      { slot_id: 1, color: '#aaaabb', used_grams: 100, used_in_plate: false },
      { slot_id: 2, color: '#112233', used_grams: 0 },
      { slot_id: 3, color: 'invalid', used_grams: 12 },
      { slot_id: 4, color: '#123456', used_grams: Number.NaN },
    ], [0], slots)).toBeUndefined();
  });
});
