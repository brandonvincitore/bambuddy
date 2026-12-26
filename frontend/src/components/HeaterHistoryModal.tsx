import { useState, useEffect } from 'react';
import { useQuery } from '@tanstack/react-query';
import { X, Flame, Square, Box, TrendingUp, TrendingDown, Minus } from 'lucide-react';
import {
  LineChart,
  Line,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ResponsiveContainer,
  Legend,
} from 'recharts';
import { api, type HeaterSensorKind, type PrinterSensorHistoryResponse } from '../api/client';
import { applyTimeFormat, formatRelativeTime, type TimeFormat } from '../utils/date';
import { useTranslation } from 'react-i18next';
import { heaterSamples, READING_GAP } from '../utils/heaterHistory';
import { heaterLabel } from '../utils/heaterLabel';
import { useDialogFocus } from '../hooks/useDialogFocus';
import { useTheme } from '../contexts/ThemeContext';
import { useUiSettings } from '../hooks/useUiSettings';

interface HeaterHistoryModalProps {
  isOpen: boolean;
  onClose: () => void;
  printerId: number;
  printerName: string;
  initialKind?: HeaterSensorKind;
  availableKinds?: HeaterSensorKind[];
}

type TimeRange = '6h' | '24h' | '48h' | '7d';

const TIME_RANGES: { value: TimeRange; label: string; hours: number }[] = [
  { value: '6h', label: '6h', hours: 6 },
  { value: '24h', label: '24h', hours: 24 },
  { value: '48h', label: '48h', hours: 48 },
  { value: '7d', label: '7d', hours: 168 },
];

const KIND_COLORS: Record<HeaterSensorKind, string> = {
  nozzle: '#fb923c',
  nozzle_2: '#f97316',
  bed: '#60a5fa',
  chamber: '#34d399',
};

const LIGHT_LINES: Record<HeaterSensorKind, string> = {
  nozzle: '#a24206',
  nozzle_2: '#ad3a0f',
  bed: '#1456ae',
  chamber: '#067051',
};

export function HeaterHistoryModal({
  isOpen,
  onClose,
  printerId,
  printerName,
  initialKind = 'nozzle',
  availableKinds = ['nozzle', 'bed', 'chamber'],
}: HeaterHistoryModalProps) {
  const { t } = useTranslation();
  const [timeRange, setTimeRange] = useState<TimeRange>('24h');
  const [kind, setKind] = useState<HeaterSensorKind>(initialKind);

  useEffect(() => {
    setKind(initialKind);
  }, [initialKind]);

  const { data: settings } = useUiSettings();

  const timeFormat: TimeFormat = settings?.time_format || 'system';

  const dialog = useDialogFocus(isOpen, false, onClose);
  const { resolvedMode } = useTheme();
  const lineColor = resolvedMode === 'dark' ? KIND_COLORS[kind] : LIGHT_LINES[kind];

  const hours = TIME_RANGES.find(r => r.value === timeRange)?.hours || 24;

  const { data, isLoading, error } = useQuery<PrinterSensorHistoryResponse>({
    queryKey: ['printer-sensor-history', printerId, hours, availableKinds.join(',')],
    queryFn: () => api.getPrinterSensorHistory(printerId, hours, availableKinds),
    enabled: isOpen,
    refetchInterval: 60000,
  });

  if (!isOpen) return null;

  const series = data?.series.find(s => s.sensor_kind === kind);

  const domainEnd = Date.now();
  const domainStart = domainEnd - hours * 60 * 60 * 1000;
  const chartData = heaterSamples(series?.data);
  const lastPoint = chartData.at(-1);
  const readingLabel = lastPoint && domainEnd - lastPoint.time > READING_GAP
    ? formatRelativeTime(new Date(lastPoint.time).toISOString(), timeFormat, t)
    : t('common.current', 'Current');
  const currentValue = lastPoint?.value;
  const currentTarget = lastPoint?.target;

  const getTrend = (values: (number | null)[]) => {
    const filtered = values.filter((v): v is number => v != null);
    if (filtered.length < 4) return 'stable';
    const firstQuarter = filtered.slice(0, Math.floor(filtered.length / 4));
    const lastQuarter = filtered.slice(-Math.floor(filtered.length / 4));
    const firstAvg = firstQuarter.reduce((a, b) => a + b, 0) / firstQuarter.length;
    const lastAvg = lastQuarter.reduce((a, b) => a + b, 0) / lastQuarter.length;
    const diff = lastAvg - firstAvg;
    if (Math.abs(diff) < 2) return 'stable';
    return diff > 0 ? 'up' : 'down';
  };

  const trend = getTrend(chartData.map(d => d.value));

  const TrendIcon = ({ trend }: { trend: string }) => {
    if (trend === 'up') return <TrendingUp className="w-4 h-4 text-red-600 dark:text-red-400" />;
    if (trend === 'down') return <TrendingDown className="w-4 h-4 text-green-600 dark:text-green-400" />;
    return <Minus className="w-4 h-4 text-gray-400 dark:text-bambu-gray" />;
  };

  const modalBg = 'var(--bg-secondary)';
  const cardBg = 'var(--bg-primary)';
  const borderColor = 'var(--border-color)';
  const textPrimary = 'var(--text-primary)';
  const textSecondary = 'var(--text-secondary)';
  const axisColor = 'var(--text-muted)';

  const kindLabel = (k: HeaterSensorKind) => {
    if (availableKinds.includes('nozzle_2') && (k === 'nozzle' || k === 'nozzle_2')) return heaterLabel(k, true, t);
    switch (k) {
      case 'nozzle':
        return t('printers.heaterHistory.nozzle', 'Nozzle');
      case 'nozzle_2':
        return t('printers.heaterHistory.nozzle2', 'Nozzle 2');
      case 'bed':
        return t('printers.heaterHistory.bed', 'Bed');
      case 'chamber':
        return t('printers.heaterHistory.chamber', 'Chamber');
    }
  };

  const KindIcon = ({ k }: { k: HeaterSensorKind }) => {
    if (k === 'nozzle' || k === 'nozzle_2') return <Flame className="w-4 h-4" />;
    if (k === 'bed') return <Square className="w-4 h-4" />;
    return <Box className="w-4 h-4" />;
  };

  return (
    <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50" onClick={onClose}>
      <div
        ref={dialog} role="dialog" aria-modal="true" aria-label={t('printers.heaterHistory.title')} tabIndex={-1}
        className="flex flex-col rounded-2xl w-[calc(100%-16px)] max-w-4xl max-h-[94dvh] overflow-hidden shadow-xl outline-none"
        style={{ backgroundColor: modalBg }}
        onClick={e => e.stopPropagation()}
      >
        <div className="flex items-center justify-between px-4 py-3 sm:px-6 sm:py-4 border-b" style={{ borderColor }}>
          <div className="min-w-0">
            <h2 className="text-lg font-semibold" style={{ color: textPrimary }}>
              {t('printers.heaterHistory.title', 'Heater History')}
            </h2>
            <p className="text-sm truncate" style={{ color: textSecondary }}>{printerName}</p>
          </div>
          <button
            onClick={onClose}
            className="p-3 rounded-lg transition-colors"
            style={{ color: textSecondary }}
            aria-label={t('common.close', 'Close')}
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="p-3 sm:p-6 space-y-3 sm:space-y-5 overflow-y-auto overscroll-contain">
          <div className="flex items-center justify-between gap-2 max-[790px]:flex-col max-[790px]:items-stretch">
            <div className="inline-flex gap-1 rounded-lg p-1 max-w-full flex-wrap max-[550px]:grid max-[550px]:grid-cols-2" style={{ backgroundColor: cardBg }}>
              {availableKinds.map(k => (
                <button
                  key={k}
                  aria-pressed={kind === k}
                  onClick={() => setKind(k)}
                  className="flex flex-1 items-center justify-center gap-1.5 px-2 min-h-10 text-sm rounded-md transition-colors sm:whitespace-nowrap"
                  style={kind === k ? { backgroundColor: KIND_COLORS[k], color: '#10161a' } : { color: textSecondary }}
                >
                  <KindIcon k={k} />
                  {kindLabel(k)}
                </button>
              ))}
            </div>

            <div className="inline-flex gap-1 rounded-lg p-1 max-w-full flex-wrap" style={{ backgroundColor: cardBg }}>
              {TIME_RANGES.map(range => (
                <button
                  key={range.value}
                  aria-pressed={timeRange === range.value}
                  onClick={() => setTimeRange(range.value)}
                  className={`flex-1 px-3 min-h-10 text-sm rounded-md transition-colors ${
                    timeRange === range.value ? 'bg-green-800 !text-white dark:bg-green-300 dark:!text-gray-950' : ''
                  }`}
                  style={timeRange !== range.value ? { color: textSecondary } : undefined}
                >
                  {range.label}
                </button>
              ))}
            </div>
          </div>

          <div className="grid grid-cols-4 gap-2 sm:gap-4 max-[590px]:grid-cols-2">
            <div className="rounded-xl p-3 sm:p-4" style={{ backgroundColor: cardBg }}>
              <p className="text-xs" style={{ color: textSecondary }}>{readingLabel}</p>
              <div className="flex items-center gap-2">
                <p className="text-2xl font-bold" style={{ color: lineColor }}>
                  {currentValue != null ? `${Math.round(currentValue)}°C` : '—'}
                </p>
                <TrendIcon trend={trend} />
              </div>
              {currentTarget != null && currentTarget > 0 && (
                <p className="text-xs mt-1" style={{ color: textSecondary }}>
                  {t('common.target', 'Target')}: {Math.round(currentTarget)}°C
                </p>
              )}
            </div>
            <div className="rounded-xl p-3 sm:p-4" style={{ backgroundColor: cardBg }}>
              <p className="text-xs" style={{ color: textSecondary }}>{t('common.average', 'Average')}</p>
              <p className="text-2xl font-bold" style={{ color: textPrimary }}>
                {series?.avg_value != null ? `${series.avg_value}°C` : '—'}
              </p>
            </div>
            <div className="rounded-xl p-3 sm:p-4" style={{ backgroundColor: cardBg }}>
              <p className="text-xs" style={{ color: textSecondary }}>{t('common.min', 'Min')}</p>
              <p className="text-2xl font-bold" style={{ color: textPrimary }}>
                {series?.min_value != null ? `${Math.round(series.min_value)}°C` : '—'}
              </p>
            </div>
            <div className="rounded-xl p-3 sm:p-4" style={{ backgroundColor: cardBg }}>
              <p className="text-xs" style={{ color: textSecondary }}>{t('common.max', 'Max')}</p>
              <p className="text-2xl font-bold" style={{ color: textPrimary }}>
                {series?.max_value != null ? `${Math.round(series.max_value)}°C` : '—'}
              </p>
            </div>
          </div>

          <div className="rounded-xl p-3 sm:p-4" style={{ backgroundColor: cardBg }}>
            {isLoading ? (
              <div className="h-64 flex items-center justify-center" style={{ color: textSecondary }}>
                {t('common.loading', 'Loading...')}
              </div>
            ) : error ? (
              <div className="h-64 flex items-center justify-center text-red-700 dark:text-red-400">
                {t('printers.heaterHistory.error', 'Failed to load history')}
              </div>
            ) : chartData.length === 0 ? (
              <div className="h-64 flex items-center justify-center" style={{ color: textSecondary }}>
                {t('printers.heaterHistory.empty', 'No data recorded yet')}
              </div>
            ) : (
              <ResponsiveContainer width="100%" height={300}>
                <LineChart data={chartData} margin={{ top: 5, right: 10, left: 0, bottom: 5 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke={borderColor} />
                  <XAxis
                    dataKey="time"
                    type="number"
                    domain={[domainStart, domainEnd]}
                    minTickGap={14}
                    tickFormatter={ts => hours > 24
                      ? new Date(ts).toLocaleDateString([], { month: 'short', day: 'numeric', ...(hours === 48 ? { hour: 'numeric' } : {}) })
                      : new Date(ts).toLocaleTimeString(
                        [],
                        applyTimeFormat({ hour: '2-digit', minute: '2-digit' }, timeFormat),
                      )
                    }
                    stroke={axisColor}
                    fontSize={11}
                  />
                  <YAxis
                    width={42}
                    stroke={axisColor}
                    fontSize={11}
                    domain={[0, 'auto']}
                    tickFormatter={v => `${Math.round(v)}°`}
                  />
                  <Tooltip
                    contentStyle={{
                      backgroundColor: modalBg,
                      border: `1px solid ${borderColor}`,
                      borderRadius: 6,
                      color: textPrimary,
                    }}
                    labelFormatter={(ts) =>
                      new Date(ts as number).toLocaleString(
                        undefined,
                        applyTimeFormat(
                          { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' },
                          timeFormat,
                        ),
                      )
                    }
                    formatter={(value) => (value != null ? `${Math.round(Number(value))}°C` : '—')}
                  />
                  <Legend />
                  <Line
                    type="monotone"
                    dataKey="value"
                    name={t('common.current', 'Current')}
                    stroke={lineColor}
                    strokeWidth={2}
                    dot={chartData.length === 1 ? { r: 3 } : false}
                    isAnimationActive={false}
                  />
                  <Line
                    type="stepAfter"
                    dataKey="target"
                    name={t('common.target', 'Target')}
                    stroke={resolvedMode === 'dark' ? '#c2c9d2' : '#525b67'}
                    strokeDasharray="4 4"
                    strokeWidth={1.5}
                    dot={false}
                    isAnimationActive={false}
                  />
                </LineChart>
              </ResponsiveContainer>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
