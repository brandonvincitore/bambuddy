import type { HeaterHistoryPoint } from '../api/client';
import { parseUTCDate } from './date';

// The service samples connected printers once per minute. Leave a visible
// gap after missed samples instead of drawing a made-up heating/cooling ramp.
export const READING_GAP = 3 * 60_000;

export function heaterSamples(points?: HeaterHistoryPoint[]) {
  const chartData: { time: number; value: number | null; target: number | null }[] = [];
  for (const point of points ?? []) {
    const time = parseUTCDate(point.recorded_at)?.getTime();
    if (time == null || !Number.isFinite(time)) continue;
    const prior = chartData.at(-1);
    if (prior && time - prior.time > READING_GAP) {
      chartData.push({ time: prior.time + 1, value: null, target: null });
    }
    chartData.push({ time, value: point.value, target: point.target });
  }
  return chartData;
}
