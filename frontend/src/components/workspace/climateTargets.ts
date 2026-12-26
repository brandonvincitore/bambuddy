import type { AMSUnit, InventoryRemainResponse, SpoolAssignment, api } from '../../api/client';
import { getEmptySlotKind, isAms3hUnit, isAms3pUnit, isBambuLabSpool } from '../../utils/amsHelpers';
import { HOUR_MS, type Sensor } from './climateHistory';
import { enclosureSpool, type WorkspaceSlot } from './workspaceSlots';

export type ClimateSettings = Awaited<ReturnType<typeof api.getUiPreferences>>;
export type PersonalLimits = Record<string, Partial<Record<Sensor, number>>>;
export interface Target {
  value: number;
  exclusive?: boolean;
  source: 'setting' | 'override' | 'guide' | 'personal';
  url?: string;
}
export interface Material {
  key: string;
  name: string;
  slots: string[];
  original: Record<Sensor, Target>;
  humidity: Target;
  temperature: Target;
}

// Only these Bambu product sheets specify <20% RH for sealed storage.
// Nozzle, glass transition and heated drying temperatures are not storage targets.
const guides = new Map([
  ['PLA BASIC', 'https://store.bblcdn.com/s7/default/3df0c03989c349d082e758e5d62c813b/Bambu_PLA_Basic_Technical_Data_Sheet_bf3411ce-be39-4db7-9669-1b4671d2196b.pdf#page=1'],
  ['PLA MATTE', 'https://store.bblcdn.com/s3/default/4b087e9267734620b66c9c7771ff7774.pdf#page=1'],
  ['PETG BASIC', 'https://store.bblcdn.com/s1/default/cb94589bf7994fdcbfa833badefae9cd/Bambu_PETG_Basic_Technical_Data_Sheet.pdf#page=1'],
  ['PETG HF', 'https://store.bblcdn.com/s6/default/20423d7f839c4a66b9712508549c68b4/Bambu_PETG_HF_TDS.pdf#page=1'],
  ['PAHT-CF', 'https://store.bblcdn.eu/s8/default/91dea87af3414d878a0696d2c51b98f7/Bambu_PAHT-CF_Technical_Data_Sheet_V2.pdf#page=1'],
  ['PPA-CF', 'https://store.bblcdn.eu/s8/default/f592e57fe69c40289897513bdd2b61bc/Bambus_PPA-CF_Technical_Data_Sheet_2ab26420-79f5-4692-888e-090006814050.pdf#page=1'],
  ['TPU 95A HF', 'https://store.bblcdn.com/s6/default/a6ca55f14aa54ddb92679d06df4700ae/Bambu_TPU_95A_HF_Technical_Data_Sheet.pdf#page=1'],
  ['ABS', 'https://store.bblcdn.com/s7/default/23b4cf2b83d5470bb96d19970b5f3ae8/Bambu_ABS_Technical_Data_Sheet_V3.pdf#page=1'],
  ['PVA', 'https://store.bblcdn.com/a370ecba2fad484bb3f82fe17b46e246.pdf#page=1'],
  ['PA6-CF', 'https://bambulab-eu.myshopify.com/en-hr/products/pa6-cf'],
]);

export function over(value: number, target: Target) {
  return target.exclusive ? value >= target.value : value > target.value;
}

function tighter(a: Target, b: Target) {
  return a.value < b.value || (a.value === b.value && a.exclusive) ? a : b;
}

function numeric(value: unknown, fallback: number, max: number) {
  if (typeof value !== 'number' && (typeof value !== 'string' || !value.trim())) return fallback;
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 && n <= max ? n : fallback;
}

function overrides(json?: string) {
  const result = new Map<string, number>();
  try {
    const data = JSON.parse(json || '{}');
    if (data && typeof data === 'object' && !Array.isArray(data)) {
      for (const [key, value] of Object.entries(data)) {
        const n = numeric(value, NaN, 100);
        if (Number.isFinite(n)) result.set(key === 'default' ? key : key.toUpperCase(), Math.trunc(n));
      }
    }
  } catch { /* Invalid optional settings leave the display bands intact. */ }
  return result;
}

// Match the scheduler's exact composite → base material → default lookup.
function materialLimit(type: string, table: Map<string, number>) {
  const first = type.trim().toUpperCase().split(/\s+/)[0];
  for (const key of [first, first.split('-')[0]]) {
    const alias = /^(NYLON|PA6|PA11|PA12|PAHT|PPA)$/.test(key) ? 'PA' : key;
    if (table.has(alias)) return table.get(alias);
  }
  return table.get('default');
}

export function climateMaterials(slots: WorkspaceSlot[], inventory: InventoryRemainResponse | undefined,
  settings: ClimateSettings = {}, personal: PersonalLimits = {}, assignments?: SpoolAssignment[]): Material[] {
  const materials = new Map<string, Material>();
  const table = overrides(settings.ams_humidity_thresholds);
  const good = numeric(settings.ams_humidity_good, 40, 100);
  const normalTemp = numeric(settings.ams_temp_good, 28, 100);
  for (const slot of slots) {
    const { label, tray, unit } = slot;
    if (!tray || tray.exists === false || getEmptySlotKind(tray) === 'physical') continue;
    // A rack reports its ambient zone here. Its dryer has separate sensors.
    if ((isAms3hUnit(unit) || isAms3pUnit(unit)) && unit?.dryer_slots?.includes(tray.id)) continue;
    const bound = enclosureSpool(slot, inventory, assignments);
    const material = bound?.material?.trim();
    const type = tray.tray_type?.trim() || material;
    if (!type) continue;
    // The printer may reduce 'PLA Matte' to 'PLA'. Ignore a stale binding
    // after a swap to another material, including a different composite.
    const matches = material && (material.toUpperCase() === type.toUpperCase() ||
      material.toUpperCase().startsWith(type.toUpperCase() + ' '));
    const spool = matches ? bound : undefined;
    const reported = tray.tray_sub_brands?.trim();
    const brand = spool?.brand?.trim();
    const prefix = /^bambu(?:\s*lab)?\s+/i;
    // Manual assignments also populate tray_sub_brands. A bare 'ABS' or
    // 'PLA Basic' is not proof of manufacturer.
    const bambu = brand ? /^bambu(\s*lab)?$/i.test(brand) : isBambuLabSpool(tray) || prefix.test(reported ?? '');
    const identified = spool && (spool.subtype || material !== type)
      ? [material, spool.subtype].filter(Boolean).join(' ') : undefined;
    const name = (identified || reported || type).replace(prefix, '');
    const key = [bambu ? 'BAMBU' : brand?.toUpperCase() ?? '', name.toUpperCase()].join('|');
    const found = materials.get(key);
    if (found) { found.slots.push(label); continue; }

    const url = bambu && guides.get(name.toUpperCase());
    const configured = materialLimit(type, table);
    let humidity: Target = { value: Math.min(good, numeric(settings.ams_humidity_fair, 60, 100)), source: 'setting' };
    if (configured != null && configured < humidity.value) humidity = { value: configured, source: 'override' };
    if (url) humidity = tighter({ value: 20, exclusive: true, source: 'guide', url }, humidity);
    const temperature: Target = { value: Math.min(normalTemp, numeric(settings.ams_temp_fair, 35, 100)), source: 'setting' };
    const original = { humidity, temperature };
    const withLimit = (sensor: Sensor): Target => {
      const custom = numeric(personal[key]?.[sensor], NaN, 100);
      return custom < original[sensor].value ? { value: custom, source: 'personal' } : original[sensor];
    };
    materials.set(key, { key, name, slots: [label], original, humidity: withLimit('humidity'), temperature: withLimit('temperature') });
  }
  return Array.from(materials.values());
}

export function strictest(materials: Material[], sensor: Sensor) {
  if (!materials.length) return;
  const target = materials.map(m => m[sensor]).reduce(tighter);
  const limiting = materials.filter(m => m[sensor].value === target.value && !!m[sensor].exclusive === !!target.exclusive);
  return { target, limiting };
}

export function cycleRunning(unit: AMSUnit) {
  // A stale timer or dryer fault must never disguise unexpected heat.
  return !unit.dry_countdown_stalled && !(unit.dry_status >= 4) &&
    (unit.dry_time > 0 || [1, 2, 3].includes(unit.dry_status));
}

export function cycleHold(unit: AMSUnit, lastCycle: number, now: number, normalTemp: number) {
  if (cycleRunning(unit)) return true;
  if (!lastCycle || unit.dry_status >= 5 || unit.dry_countdown_stalled) return false;
  const elapsed = now - lastCycle;
  // Give the air a few samples to settle. Bound residual heat suppression
  // by the same two-hour grace window used by the existing AMS recorder.
  return elapsed >= 0 && elapsed < 2 * HOUR_MS &&
    (elapsed < HOUR_MS / 4 || (unit.temp != null && unit.temp > normalTemp));
}
