// Pure-function helpers for the SliceModal's per-slot preset selection.
// Selection rules:
// - Tier order is local → orca_cloud → cloud → standard. Local imports
//   outrank everything else because the user explicitly imported them
//   for this install; standard (bundled) is the final fallback.
// - A preset can appear in multiple tiers. Search in order.

import type {
  PresetRef,
  PresetSource,
  UnifiedPreset,
  UnifiedPresetsResponse,
} from '../api/client';
import { colorsAreSimilar, normalizeColorForCompare } from './amsHelpers';
import {
  presetCompatibility,
  type PrinterCompatibilityIndex,
} from './slicerPrinterMatch';

export type Slot = 'printer' | 'process' | 'filament';

export const SLICE_MODAL_TIER_ORDER = ['local', 'orca_cloud', 'cloud', 'standard'] as const;

const TIER_BONUS: Record<PresetSource, number> = {
  local: 1.75,
  orca_cloud: 1.5,
  cloud: 1.0,
  standard: 0.5,
};

export function refValue(ref: PresetRef): string {
  return `${ref.source}:${ref.id}`;
}

// The listing drops the Standard presets that Bambu Cloud's stock list also
// has (#3386). A ref saved with one of those — a pipeline, an AMS slot's
// preset — is pointed at the cloud twin the listing names instead.
export function listedRef(by: UnifiedPresetsResponse, ref: PresetRef): PresetRef {
  return by.stock_aliases?.[refValue(ref)] ?? ref;
}

export function pickDefault(by: UnifiedPresetsResponse, slot: Slot): PresetRef | null {
  for (const tier of SLICE_MODAL_TIER_ORDER) {
    const list = by[tier][slot];
    if (list.length > 0) {
      return { source: list[0].source, id: list[0].id };
    }
  }
  return null;
}

// Resolve a PresetRef back to its UnifiedPreset within the named slot, or
// null if it no longer resolves (e.g. the preset was deleted between the
// listing fetch and selection).
export function findPreset(
  by: UnifiedPresetsResponse,
  ref: PresetRef | null,
  slot: Slot,
): UnifiedPreset | null {
  if (!ref) return null;
  return by[ref.source][slot].find((p) => p.id === ref.id) ?? null;
}

// Find a preset by exact name across tiers (local → cloud → standard). Used
// to honour the printer / process preset names a 3MF was prepared with.
export function findPresetByName(
  by: UnifiedPresetsResponse,
  slot: Slot,
  name: string | null | undefined,
): PresetRef | null {
  if (!name) return null;
  for (const tier of SLICE_MODAL_TIER_ORDER) {
    const p = by[tier][slot].find((x) => x.name === name);
    if (p) return { source: p.source, id: p.id };
  }
  return null;
}

// Prefer a compatible embedded preset, then printer matches, unknown compatibility and finally tier order (#1325).
export function pickProcessDefault(
  by: UnifiedPresetsResponse,
  printerName: string | null,
  compatIndex: PrinterCompatibilityIndex,
  preferredName?: string | null,
): PresetRef | null {
  const preferred = findPresetByName(by, 'process', preferredName);
  if (preferred) {
    const p = findPreset(by, preferred, 'process');
    if (p && presetCompatibility(p, 'process', printerName, compatIndex) !== 'mismatch') {
      return preferred;
    }
  }
  for (const wanted of ['match', 'unknown'] as const) {
    for (const tier of SLICE_MODAL_TIER_ORDER) {
      const candidates = by[tier].process.filter(
        (p) => presetCompatibility(p, 'process', printerName, compatIndex) === wanted,
      );
      const chosen = preferDefaultLayerHeight(candidates);
      if (chosen) return { source: chosen.source, id: chosen.id };
    }
  }
  return pickDefault(by, 'process');
}

// Bambu's default layer height, and the one its own presets are named
// "Standard" at. Used only to order candidates that are equally valid.
const DEFAULT_LAYER_HEIGHT_MM = 0.2;

// Leading "<n>mm" on a process preset name — "0.20mm Standard @BBL X1C".
const PROCESS_LAYER_HEIGHT = /^\s*([\d.]+)\s*mm\b/i;

/**
 * Pick the best of a set of process presets that are all equally compatible.
 *
 * Alphabetical order puts the slowest profiles first. Prefer a layer height near 0.2 mm (#2982).
 * Ties break toward the coarser height, then toward the earlier name, so the
 * result stays deterministic. A name with no readable height sorts last but
 * is still eligible — an imported preset called "My Draft" must remain
 * pickable when it is the only candidate.
 */
function preferDefaultLayerHeight(candidates: UnifiedPreset[]): UnifiedPreset | null {
  let best: UnifiedPreset | null = null;
  let bestDistance = Number.POSITIVE_INFINITY;
  let bestHeight = Number.NEGATIVE_INFINITY;
  for (const p of candidates) {
    const match = PROCESS_LAYER_HEIGHT.exec(p.name);
    const height = match ? Number.parseFloat(match[1]) : Number.NaN;
    const usable = Number.isFinite(height) && height > 0;
    const distance = usable
      ? Math.abs(height - DEFAULT_LAYER_HEIGHT_MM)
      : Number.POSITIVE_INFINITY;
    if (best == null || distance < bestDistance
      || (distance === bestDistance && usable && height > bestHeight)) {
      best = p;
      bestDistance = distance;
      bestHeight = usable ? height : Number.NEGATIVE_INFINITY;
    }
  }
  return best;
}

/**
 * True when ``preset`` states a material and it is not the one the plate slot
 * asks for.
 *
 * Deliberately three-valued in effect: a preset with no stated material is not
 * "different", it is unknown, and stays eligible. 32 profiles in the shipped
 * BBL bundle inherit from a parent the bundle doesn't contain, so their
 * material genuinely cannot be resolved — excluding those would leave slots
 * with nothing to pick.
 */
export function statesDifferentMaterial(
  preset: Pick<UnifiedPreset, 'filament_type'>,
  requiredType: string,
): boolean {
  const required = requiredType.trim().toUpperCase();
  const stated = (preset.filament_type ?? '').trim().toUpperCase();
  return Boolean(required) && Boolean(stated) && required !== stated;
}

export function pickFilamentForSlot(
  by: UnifiedPresetsResponse,
  required: { type: string; color: string },
  printerName: string | null,
  compatIndex: PrinterCompatibilityIndex,
): PresetRef | null {
  // Score every filament preset against the plate slot's required (type,
  // colour) and pick the highest. Mirrors the AMS slot-mapping match in the
  // print/schedule modal: type match dominates, exact-colour-match bumps over
  // similar-colour-match, and a small per-tier bonus breaks ties so cloud
  // user customisations win over standard bundled fallbacks of equal merit.
  // A colour match cannot override printer compatibility (#1851). Only fall back to
  // incompatible presets if no other candidates exist. Reject a known material
  // mismatch, but allow inherited profiles whose material is unknown (#2982).
  const reqType = required.type.trim().toUpperCase();
  const reqColor = normalizeColorForCompare(required.color);

  // Prefer matching material first, then a matching printer within each
  // material group. A wrong-material option still gives the user a starting point.
  const bestByCompatibility: Array<{ ref: PresetRef; score: number } | undefined> = [];
  for (const tier of SLICE_MODAL_TIER_ORDER) {
    for (const p of by[tier].filament) {
      let score = 0;
      const presetType = (p.filament_type ?? '').trim().toUpperCase();
      const presetColor = normalizeColorForCompare(p.filament_colour ?? '');
      if (reqType && presetType && reqType === presetType) score += 10;
      if (reqColor && presetColor) {
        if (presetColor === reqColor) score += 5;
        else if (colorsAreSimilar(p.filament_colour ?? '', required.color)) score += 2;
      }
      score += TIER_BONUS[tier];
      const wrongMaterial = statesDifferentMaterial(p, reqType);
      const wrongPrinter = presetCompatibility(p, 'filament', printerName, compatIndex) === 'mismatch';
      const priority = (wrongMaterial ? 2 : 0) + (wrongPrinter ? 1 : 0);
      const best = bestByCompatibility[priority];
      if (best == null || score > best.score) {
        bestByCompatibility[priority] = { ref: { source: p.source, id: p.id }, score };
      }
    }
  }
  return bestByCompatibility.find((candidate) => candidate != null)?.ref ?? null;
}
