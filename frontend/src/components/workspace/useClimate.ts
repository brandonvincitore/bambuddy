import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api, type AMSUnit } from '../../api/client';
import { normalizeHistory } from './climateHistory';
import { cycleHold, cycleRunning, type PersonalLimits } from './climateTargets';

function readLimits(key: string): PersonalLimits {
  try {
    const saved = JSON.parse(localStorage.getItem(key) ?? 'null');
    if (saved && typeof saved === 'object' && !Array.isArray(saved)) return saved;
  } catch { /* A blocked storage area must not block the live readings. */ }
  return {};
}

export function useClimatePreferences(preferenceKey: string) {
  const key = preferenceKey + ':storage-limits';
  const [limits, setLimits] = useState(() => readLimits(key));
  const { data: settings } = useQuery({
    queryKey: ['ui-preferences'], queryFn: api.getUiPreferences, staleTime: 60_000,
  });
  function save(next: PersonalLimits) {
    try {
      localStorage.setItem(key, JSON.stringify(next));
      setLimits(next);
      return true;
    } catch { return false; }
  }
  return { limits, save, settings, preferenceKey };
}
export type ClimatePreferences = ReturnType<typeof useClimatePreferences>;

export function useClimateHistory(printerId: number, amsId: number, hours: number, enabled: boolean) {
  return useQuery({
    queryKey: ['ams-history', printerId, amsId, hours],
    queryFn: () => api.getAMSHistory(printerId, amsId, hours),
    enabled, staleTime: 240_000, refetchInterval: 300_000, retry: false,
    select: historySamples,
  });
}

function historySamples(response: Awaited<ReturnType<typeof api.getAMSHistory>>) {
  return normalizeHistory(response.data);
}

// The sensor API does not contain past dryer states. Persist only the last
// witnessed cycle and end of its cooldown so reloading doesn't turn a warm
// dryer into a storage alarm. Never infer a dryer cycle from heat alone.
type Cycle = { last: number; settled?: number };
function lastCycle(key: string): Cycle {
  try {
    const saved = JSON.parse(localStorage.getItem(key) ?? 'null') as Cycle | null;
    if (saved && Number.isFinite(saved.last) && saved.last <= Date.now()) return saved;
  } catch { /* Use in-memory tracking when storage is disabled. */ }
  return { last: 0 };
}

export function useCycle(unit: AMSUnit, printerId: number, normalTemp: number) {
  const key = 'workspace:ams-cycle:' + printerId + ':' + unit.id;
  const [cycle, setCycle] = useState(() => lastCycle(key));
  const [now, setNow] = useState(Date.now);
  const running = cycleRunning(unit);
  const holding = running || (!cycle.settled && cycleHold(unit, cycle.last, now, normalTemp));
  useEffect(() => {
    const tick = () => {
      const time = Date.now();
      setNow(time);
      if (running) setCycle({ last: time });
    };
    tick();
    const timer = window.setInterval(tick, 60_000);
    return () => clearInterval(timer);
  }, [running]);
  useEffect(() => {
    if (!cycle.last) return;
    if (!holding && !cycle.settled) {
      setCycle({ last: cycle.last, settled: Math.min(Date.now(), cycle.last + 7_200_000) });
      return;
    }
    try { localStorage.setItem(key, JSON.stringify(cycle)); } catch { /* Optional. */ }
  }, [key, holding, cycle]);
  return { holding, after: cycle.settled ?? cycle.last };
}
