import type { AMSHistoryPoint } from '../../api/client';
import { parseUTCDate } from '../../utils/date';

export type Sensor = 'humidity' | 'temperature';
export type Sample = { time: number; humidity: number | null; temperature: number | null };

export const HOUR_MS = 3_600_000;
// The recorder runs every five minutes. Allow scheduling jitter, but a
// missed reading breaks both the chart line and any continuous duration.
export const GAP_MS = 7.5 * 60_000;

function validHumidity(value: number | null): value is number {
  return value != null && value >= 0 && value <= 100 && Number.isFinite(value);
}

export function normalizeHistory(points?: AMSHistoryPoint[]): Sample[] {
  const readings: Sample[] = [];
  for (const point of points ?? []) {
    const time = parseUTCDate(point.recorded_at)?.getTime();
    if (time == null || !Number.isFinite(time)) continue;
    readings.push({
      time,
      humidity: validHumidity(point.humidity) ? point.humidity : null,
      temperature: Number.isFinite(point.temperature) ? point.temperature : null,
    });
  }
  readings.sort((a, b) => a.time - b.time);
  const samples: Sample[] = [];
  for (const reading of readings) {
    const previous = samples.at(-1);
    if (previous && reading.time - previous.time > GAP_MS) {
      samples.push({ time: previous.time + 1, humidity: null, temperature: null });
    }
    samples.push(reading);
  }
  return samples;
}

// This is the first observed reading in the current run. It cannot tell us
// when the threshold was crossed or which spools were installed back then.
export function outsideSince(
  samples: Sample[], sensor: Sensor, now: number, exceeds: (value: number) => boolean, after = -Infinity,
): number | undefined {
  let since: number | undefined;
  for (let i = samples.length - 1; i >= 0; i--) {
    const sample = samples[i];
    if (sample.time > now) continue;
    if (sample.time <= after || (since ?? now) - sample.time > GAP_MS) break;
    const value = sample[sensor];
    if (value == null || !exceeds(value)) break;
    since = sample.time;
  }
  return since;
}

function median(values: number[]): number {
  values.sort((a, b) => a - b);
  const middle = Math.floor(values.length / 2);
  return values.length % 2 ? values[middle] : (values[middle - 1] + values[middle]) / 2;
}

// Compare two half-hour windows, so a momentary spike from opening the lid
// cannot trigger a desiccant advisory. Cooling can raise RH without adding
// moisture, so require stable temperature across the entire six hours.
export function humidityRise(
  samples: Sample[], now: number, currentRH: number | null, currentTemp: number | null, after = -Infinity,
): number | undefined {
  if (!validHumidity(currentRH) || currentTemp == null || !Number.isFinite(currentTemp)) return;
  const start = now - 6 * HOUR_MS;
  if (after >= start) return;
  const first: number[] = [];
  const last: number[] = [];
  let previous = start;
  let minTemp = currentTemp;
  let maxTemp = currentTemp;
  let latest = currentRH;
  for (const { time, humidity, temperature } of samples) {
    if (time < start || time > now) continue;
    if (time - previous > GAP_MS || !validHumidity(humidity) || temperature == null || !Number.isFinite(temperature)) return;
    previous = time;
    minTemp = Math.min(minTemp, temperature);
    maxTemp = Math.max(maxTemp, temperature);
    if (maxTemp - minTemp > 2) return;
    if (time <= start + HOUR_MS / 2) first.push(humidity);
    if (time >= now - HOUR_MS / 2) last.push(humidity);
    latest = humidity;
  }
  if (now - previous > GAP_MS || first.length < 4 || last.length < 4) return;
  const baseline = median(first);
  const rise = median(last) - baseline;
  if (rise < 5 || Math.min(currentRH, latest) - baseline < 5) return;
  return Math.round(rise * 10) / 10;
}
