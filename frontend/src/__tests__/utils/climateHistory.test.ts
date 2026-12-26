import { describe, expect, it } from 'vitest';
import {
  GAP_MS, HOUR_MS, humidityRise, normalizeHistory, outsideSince, type Sample,
} from '../../components/workspace/climateHistory';

const now = Date.UTC(2026, 11, 12, 20);
const step = 5 * 60_000;

function sample(minutesAgo: number, humidity: number | null = 30, temperature: number | null = 24): Sample {
  return { time: now - minutesAgo * 60_000, humidity, temperature };
}

function sixHours(): Sample[] {
  // The API window starts between readings, and the latest is two minutes old.
  return Array.from({ length: 72 }, (_, i) => sample(357 - i * 5, 18 + Math.round(i / 7)));
}

describe('AMS climate records', () => {
  it('sorts UTC stamps, tolerates invalid data and breaks the line after missing readings', () => {
    const base = { humidity: 0, humidity_raw: 0, temperature: 0 };
    const points = [
      { ...base, recorded_at: '2026-12-12T20:00:00Z', temperature: Infinity, humidity: 110 },
      { ...base, recorded_at: '2026-12-12T19:45:00' },
      { ...base, recorded_at: 'bad-date' },
      { ...base, recorded_at: '2026-12-12T20:50:00+01:00', humidity: null, humidity_raw: 75 },
    ];
    expect(normalizeHistory(points)).toEqual([
      sample(15, 0, 0), sample(10, null, 0),
      { time: now - 2 * step + 1, humidity: null, temperature: null },
      sample(0, null, null),
    ]);
    expect(normalizeHistory()).toEqual([]);
  });

  it('counts only the most recent uninterrupted readings under the current rule', () => {
    const points = [sample(17), sample(12, 19), sample(7, 20), sample(2), sample(-3, 0)];
    expect(outsideSince(points, 'humidity', now, v => v >= 20)).toBe(sample(7).time);
    expect(outsideSince(points, 'humidity', now, v => v > 20)).toBe(sample(2).time);
    expect(outsideSince(points, 'temperature', now, v => v > 20)).toBe(sample(17).time);
    expect(outsideSince(points, 'temperature', now, v => v > 25)).toBeUndefined();
  });

  it('resets at missing readings, missing samples and dryer activity', () => {
    const high = (value: number) => value > 20;
    const points = [sample(25), sample(15), sample(10, null), sample(5), sample(0)];
    expect(outsideSince(points, 'humidity', now, high)).toBe(sample(5).time);
    expect(outsideSince(points, 'temperature', now, high)).toBe(sample(15).time);
    expect(outsideSince(points, 'temperature', now, high, sample(5).time)).toBe(now);
    expect(outsideSince(points, 'temperature', now, high, now)).toBeUndefined();
    expect(outsideSince(points, 'humidity', now + GAP_MS + 1, high)).toBeUndefined();
    expect(outsideSince([sample(5), sample(0, null)], 'humidity', now, high)).toBeUndefined();
    expect(outsideSince([], 'humidity', now, high)).toBeUndefined();
  });
});

describe('early humidity advisory', () => {
  it('uses sustained six-hour changes in percentage points, even from zero', () => {
    const points = sixHours();
    expect(humidityRise(points, now, 28, 24)).toBe(10);
    const stepped = points.map((p, i) => ({ ...p, humidity: i < 36 ? 0 : 5 }));
    expect(humidityRise(stepped, now, 5, 26)).toBe(5);
    expect(humidityRise(stepped, now, 4, 24)).toBeUndefined();
    expect(humidityRise(stepped.map(p => ({ ...p, humidity: p.humidity * .9 })), now, 5, 24)).toBeUndefined();
  });

  it('rejects a one-sample excursion and a rise that has already subsided', () => {
    const points = sixHours();
    const spike = points.map(p => ({ ...p, humidity: 18 }));
    spike[71].humidity = 49;
    expect(humidityRise(spike, now, 49, 24)).toBeUndefined();
    expect(humidityRise(points, now, 18, 24)).toBeUndefined();
    points[71].humidity = 18;
    expect(humidityRise(points, now, 28, 24)).toBeUndefined();
  });

  it('requires fresh coverage with no gaps and no invalid humidity or temperature values', () => {
    const points = sixHours();
    expect(humidityRise(points.slice(5), now, 28, 24)).toBeUndefined();
    expect(humidityRise(points.filter((_, i) => i !== 34), now, 28, 24)).toBeUndefined();
    expect(humidityRise(points.slice(0, -2), now, 28, 24)).toBeUndefined();
    expect(humidityRise([sample(357, 18), sample(0)], now, 30, 24)).toBeUndefined();
    expect(humidityRise(points, now, null, 24)).toBeUndefined();
    expect(humidityRise(points, now, 28, null)).toBeUndefined();
    expect(humidityRise(points, now, 120, 24)).toBeUndefined();
    points[23].humidity = null;
    expect(humidityRise(points, now, 28, 24)).toBeUndefined();
  });

  it('ignores future data and declines to infer moisture gain during heating, cooling or recent drying', () => {
    const points = sixHours();
    expect(humidityRise([...points, sample(-3, 0, 70)], now, 28, 24)).toBe(10);
    expect(humidityRise(points, now, 28, 24, now - 2 * HOUR_MS)).toBeUndefined();
    expect(humidityRise(points, now, 28, 21)).toBeUndefined();
    points[2].temperature = 38;
    expect(humidityRise(points, now, 28, 24)).toBeUndefined();
    points[2].temperature = null;
    expect(humidityRise(points, now, 28, 24)).toBeUndefined();
  });
});
