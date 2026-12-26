import type { HeaterSensorKind } from '../api/client';

// The H2's physical left nozzle is extruder 1 and maps to 'nozzle'.
// Its right nozzle is extruder 0 and maps to 'nozzle_2' in printer status.
export function heaterLabel(kind: HeaterSensorKind, dual: boolean, t: (key: string) => string) {
  if (dual && kind === 'nozzle') return t('inventory.leftNozzle');
  if (kind === 'nozzle_2') return t('inventory.rightNozzle');
  return t('printers.temperatures.' + kind);
}
