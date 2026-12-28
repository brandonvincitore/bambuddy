// Shared frontend helpers for the per-filament chamber-target map (#1468).
// Mirrors backend `PrintScheduler.DEFAULT_PREHEAT_FILAMENT_TARGETS`. Values
// are chamber-temperature recommendations from BambuStudio's bundled filament
// profiles; users can override the whole map via the Settings → Workflow card.

import { MAX_CHAMBER_TEMP_C } from './printer';

export const DEFAULT_PREHEAT_FILAMENT_TARGETS: Record<string, number> = {
  'PA-CF': 55,
  PA: 50,
  PC: 50,
  'PC-FR': 50,
  ABS: 45,
  ASA: 45,
  'PETG-CF': 40,
  PETG: 0,
  PLA: 0,
  TPU: 0,
  PVA: 0,
  default: 0,
};

// Stable display order for the editor, with engineering filaments first.
export const PREHEAT_FILAMENT_ORDER: readonly string[] = Object.keys(DEFAULT_PREHEAT_FILAMENT_TARGETS);

export function parsePreheatFilamentTargets(raw: string): Record<string, number> {
  if (!raw) return { ...DEFAULT_PREHEAT_FILAMENT_TARGETS };
  try {
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      const out: Record<string, number> = {};
      for (const [key, value] of Object.entries(parsed)) {
        const num = typeof value === 'number' ? value : Number(value);
        if (Number.isFinite(num)) {
          out[key] = Math.max(0, Math.min(MAX_CHAMBER_TEMP_C, Math.round(num)));
        }
      }
      if (out.default === undefined) out.default = DEFAULT_PREHEAT_FILAMENT_TARGETS.default;
      return out;
    }
  } catch {
    // fall through to defaults
  }
  return { ...DEFAULT_PREHEAT_FILAMENT_TARGETS };
}

export function serializePreheatFilamentTargets(map: Record<string, number>): string {
  // Emit all defined targets in display order to keep stored JSON stable.
  const out: Record<string, number> = {};
  for (const key of PREHEAT_FILAMENT_ORDER) {
    if (map[key] !== undefined) out[key] = map[key];
  }
  // Preserve any custom keys the user added that aren't in our canonical order.
  for (const [key, value] of Object.entries(map)) {
    if (!(key in out)) out[key] = value;
  }
  return JSON.stringify(out);
}
