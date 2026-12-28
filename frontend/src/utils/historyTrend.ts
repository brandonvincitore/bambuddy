export type TimeRange = '6h' | '24h' | '48h' | '7d';

export const TIME_RANGES: { value: TimeRange; label: string; hours: number }[] = [
  { value: '6h', label: '6h', hours: 6 },
  { value: '24h', label: '24h', hours: 24 },
  { value: '48h', label: '48h', hours: 48 },
  { value: '7d', label: '7d', hours: 168 },
];

export function getTrend(values: (number | null)[]) {
  const filtered = values.filter((v): v is number => v != null);
  if (filtered.length < 4) return 'stable';
  const firstQuarter = filtered.slice(0, Math.floor(filtered.length / 4));
  const lastQuarter = filtered.slice(-Math.floor(filtered.length / 4));
  const firstAvg = firstQuarter.reduce((a, b) => a + b, 0) / firstQuarter.length;
  const lastAvg = lastQuarter.reduce((a, b) => a + b, 0) / lastQuarter.length;
  const diff = lastAvg - firstAvg;
  if (Math.abs(diff) < 2) return 'stable';
  return diff > 0 ? 'up' : 'down';
}
