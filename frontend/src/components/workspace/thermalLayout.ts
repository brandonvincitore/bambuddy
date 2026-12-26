import { createContext } from 'react';
import { useTranslation } from 'react-i18next';
import type { PrinterStatus } from '../../api/client';
import { heaterLabel } from '../../utils/heaterLabel';

export const thermalChoices = ['auto', 'diagram', 'readouts', 'side', 'gauges', 'strip', 'separate'] as const;
export type ThermalChoice = typeof thermalChoices[number];
export type ThermalMode = Exclude<ThermalChoice, 'auto' | 'separate'>;

export const ThermalLayout = createContext<ThermalMode | null>(null);

export type FanKey = 'part' | 'aux' | 'aux2' | 'chamber';
export interface FanReading { key: FanKey; label: string; shortLabel: string; value: number }

export function useHeaterReadings(status?: PrinterStatus) {
  const { t } = useTranslation();
  const readings = status?.temperatures;
  const kinds = (['nozzle', 'nozzle_2', 'bed', 'chamber'] as const).filter(k => readings?.[k] != null);
  const dual = kinds.includes('nozzle_2');
  const heaters = kinds.map(kind => ({
    kind, label: heaterLabel(kind, dual, t), value: readings![kind]!, target: readings![`${kind}_target`],
    active: dual && ((kind === 'nozzle' && status?.active_extruder === 1) ||
      (kind === 'nozzle_2' && status?.active_extruder === 0)),
  }));
  return { heaters, kinds };
}

export type HeaterReading = ReturnType<typeof useHeaterReadings>['heaters'][number];
