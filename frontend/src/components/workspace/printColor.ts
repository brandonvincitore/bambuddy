import type { PlateFilament } from '../../types/plates';
import { slotColor, type WorkspaceSlot } from './workspaceSlots';

// Use the whole plate's estimates so a short color change doesn't repaint the
// card. The job mapping indexes slicer slots from 1 and holds global tray IDs.
export function printColor(
  filaments: Pick<PlateFilament, 'slot_id' | 'color' | 'used_grams' | 'used_in_plate'>[] | undefined,
  mapping: number[] | undefined,
  slots: WorkspaceSlot[],
): string | undefined {
  const grams = new Map<string, number>();
  for (const filament of filaments ?? []) {
    const { used_grams: weight, slot_id } = filament;
    if (filament.used_in_plate === false || !Number.isFinite(weight) || weight <= 0) continue;
    const tray = mapping?.[slot_id - 1];
    const physical = tray != null && tray >= 0 ? slotColor(slots.find(slot => slot.id === tray)) : undefined;
    const color = (physical ?? /^#?([\da-f]{6})(?:[\da-f]{2})?$/i.exec(filament.color)?.[1])?.toLowerCase();
    if (color) grams.set(color, (grams.get(color) ?? 0) + weight);
  }
  return Array.from(grams).sort((a, b) => b[1] - a[1])[0]?.[0];
}
