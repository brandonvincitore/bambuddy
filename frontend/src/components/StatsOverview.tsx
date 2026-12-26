import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import { ArrowUpRight, Ban, ChartNoAxesColumn, CheckCircle, ChevronDown, Clock, Coins, Disc3, FolderOpen, Layers, XCircle } from 'lucide-react';
import type { ArchiveSlim, ArchiveStats } from '../api/client';
import { formatDateOnly, formatDateTime, formatDuration, type TimeFormat } from '../utils/date';
import { splitFilamentTypes } from '../utils/filamentTypes';
import { formatWeight } from '../utils/weight';
import { MetricToggle, type Metric } from './MetricToggle';

interface OverviewProps {
  stats: ArchiveStats;
  archives?: ArchiveSlim[];
  printerMap: Map<string, string>;
  currency: string;
  timeFormat: TimeFormat;
  visible: string[];
  filtered: boolean;
  clearFilters: () => void;
}

function elapsed(seconds: number) {
  return seconds < 60
    ? seconds.toLocaleString(undefined, { style: 'unit', unit: 'second' })
    : formatDuration(seconds);
}

function PrintTotals({ stats, archives, currency }: Pick<OverviewProps, 'stats' | 'archives' | 'currency'>) {
  const { t } = useTranslation();
  // Only a complete log can give us minutes. The server otherwise reports
  // tenths of an hour, which we shouldn't convert into exact timings.
  const duration = useMemo(() => {
    if (archives?.length === stats.total_prints && archives.every(run => run.actual_time_seconds != null)) {
      const seconds = archives.reduce((sum, run) => sum + (run.actual_time_seconds ?? 0), 0);
      // Allow half a tenth of an hour for rounding. A larger discrepancy
      // means the two queries may be looking at different runs.
      const reportedSeconds = Math.round(stats.total_print_time_hours * 3600);
      if (seconds > 0 && Math.abs(seconds - reportedSeconds) <= 180) return elapsed(seconds);
    }
    return stats.total_print_time_hours
      ? stats.total_print_time_hours.toLocaleString(undefined, { style: 'unit', unit: 'hour', maximumFractionDigits: 1 })
      : null;
  }, [stats.total_print_time_hours, stats.total_prints, archives]);
  const metrics = [
    { Icon: Layers, label: t('stats.totalPrints'), value: stats.total_prints.toLocaleString() },
    { Icon: Clock, label: t('stats.printTime'), value: duration },
    { Icon: Disc3, label: t('stats.filamentUsed'), value: stats.total_filament_grams ? formatWeight(stats.total_filament_grams) : null },
    { Icon: Coins, label: t('stats.filamentCost'), value: stats.total_cost ? currency + stats.total_cost.toFixed(2) : null },
  ];
  const other = stats.total_prints - stats.successful_prints - stats.failed_prints - (stats.cancelled_prints ?? 0);
  const outcomes = [
    { label: t('archives.runLog.status.completed'), count: stats.successful_prints, tone: 'completed' },
    { label: t('archives.runLog.status.failed'), count: stats.failed_prints, tone: 'failed' },
    { label: t('archives.runLog.status.cancelled'), count: stats.cancelled_prints, tone: 'cancelled' },
    { label: t('editArchive.failureReasons.other'), count: other, tone: 'other' },
  ].filter(result => result.count > 0);

  return (
    <section className="ws-insight-card ws-insight-totals" aria-label={t('stats.quickStats')}>
      <dl>
        {metrics.map(({ Icon, label, value }) => (
          <div key={label}>
            <dt><Icon aria-hidden size={17} />{label}</dt>
            <dd>{value ?? <span aria-label={t('common.unavailable')}>—</span>}</dd>
          </div>
        ))}
      </dl>
      {outcomes.length > 0 && (
        <div className="ws-insight-results">
          <div className="ws-insight-track" aria-hidden>
            {outcomes.map(({ tone, count }) => <i key={tone} data-result={tone} style={{ width: (count / stats.total_prints * 100) + '%' }} />)}
          </div>
          {outcomes.map(({ tone, count, label }) => (
            <span key={tone} data-result={tone}><b>{count.toLocaleString()}</b> {label}</span>
          ))}
        </div>
      )}
    </section>
  );
}

function ByMaterial({ runs }: { runs: ArchiveSlim[] }) {
  const { t } = useTranslation();
  const [metric, setMetric] = useState<Metric>('weight');
  const [expanded, setExpanded] = useState(false);
  const materials = useMemo(() => {
    const groups = new Map<string, { name: string; weight: number; prints: number }>();
    for (const run of runs) {
      // The log only knows the weight of the whole print. Keep a mixed
      // print together rather than charging each material a guessed share.
      const name = splitFilamentTypes(run.filament_type).sort().join(' + ');
      const group = groups.get(name) ?? { name, weight: 0, prints: 0 };
      group.prints++;
      group.weight += run.filament_used_grams ?? 0;
      groups.set(name, group);
    }
    return [...groups.values()];
  }, [runs]);
  const hasWeights = materials.some(group => group.weight > 0);
  const by = hasWeights && metric === 'weight' ? 'weight' : 'prints';
  const total = materials.reduce((sum, group) => sum + group[by], 0);
  const sorted = materials.filter(group => group[by] > 0).sort((a, b) => b[by] - a[by]);
  if (!materials.some(group => group.name)) return null;

  return (
    <section className="ws-insight-card ws-insight-materials">
      <header>
        <h2>{t('stats.byMaterial')}</h2>
        {hasWeights ? (
          <MetricToggle value={by} onChange={setMetric} exclude={['time']} label={t('stats.byMaterial')} />
        ) : <span>{t('stats.filamentByPrints')}</span>}
      </header>
      <dl>
        {sorted.slice(0, expanded ? undefined : 5).map(group => (
          <div key={group.name}>
            <dt>{group.name || t('common.unknown')}</dt>
            <dd>{by === 'weight' ? formatWeight(group.weight) : group.prints.toLocaleString()}</dd>
            <dd aria-hidden className="ws-insight-track"><i style={{ width: (group[by] / total * 100) + '%' }} /></dd>
          </div>
        ))}
      </dl>
      {sorted.length > 5 && (
        <button aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
          {expanded ? t('common.collapse') : t('common.plusNMore', { count: sorted.length - 5 })}
        </button>
      )}
    </section>
  );
}

function RecentPrint({ run, printer, currency, timeFormat }: { run: ArchiveSlim; printer?: string; currency: string; timeFormat: TimeFormat }) {
  const { t } = useTranslation();
  const failed = run.status === 'failed' || run.status === 'aborted';
  const completed = run.status === 'completed';
  const Icon = completed ? CheckCircle : failed ? XCircle : ['skipped', 'stopped', 'cancelled'].includes(run.status) ? Ban : Clock;
  const material = splitFilamentTypes(run.filament_type).join(' + ');
  const actual = run.actual_time_seconds && run.actual_time_seconds > 0 ? elapsed(run.actual_time_seconds) : null;
  const estimated = completed && actual && run.print_time_seconds && run.print_time_seconds > 0
    ? elapsed(run.print_time_seconds) : null;
  const details = [
    [t('common.printer'), printer],
    [t('common.date'), formatDateTime(run.started_at || run.created_at, timeFormat)],
    [t('stats.printTime'), estimated ? t('archivePage.withEstimate', { value: actual, estimate: estimated }) : actual],
    [t('stats.filamentCost'), run.cost != null ? currency + run.cost.toFixed(2) : null],
    [t('stats.energyUsed'), run.energy_kwh ? run.energy_kwh.toFixed(3) + ' kWh' : null],
    [t('stats.energyCost'), run.energy_cost ? currency + run.energy_cost.toFixed(2) : null],
    [t('stats.wearCost'), run.wear_cost ? currency + run.wear_cost.toFixed(2) : null],
  ];
  return (
    <details className="ws-insight-run">
      <summary>
        <span className="ws-insight-name">
          <b>{run.print_name || t('common.print')}</b>
          <span>{[formatDateOnly(run.created_at), material].filter(Boolean).join(' · ')}</span>
        </span>
        <span className="ws-insight-status" data-result={run.status}>
          <Icon size={16} aria-hidden />
          {t('archives.runLog.status.' + run.status, { defaultValue: run.status })}
        </span>
        <span className="ws-insight-amount">
          {actual && <b>{actual}</b>}
          {run.filament_used_grams != null && <span>{formatWeight(run.filament_used_grams)}</span>}
        </span>
        <ChevronDown size={17} aria-hidden />
      </summary>
      <dl>
        {details.map(([label, value]) => value && <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}
      </dl>
    </details>
  );
}

export function StatsOverview({ stats, archives, printerMap, currency, timeFormat, visible, filtered, clearFilters }: OverviewProps) {
  const { t } = useTranslation();
  if (!stats.total_prints) {
    return (
      <section className="ws-insight-card ws-insight-empty">
        <ChartNoAxesColumn aria-hidden />
        <h2>{filtered ? t('inventory.noResults') : t('projects.noPrintsYet')}</h2>
        {filtered ? (
          <button className="ws-action" onClick={clearFilters}>{t('inventory.clearFilters')}</button>
        ) : (
          <>
            <p>{t('stats.emptyOverview')}</p>
            {visible.includes('files') && <Link className="ws-action ws-primary" to="/files"><FolderOpen />{t('uploadModal.browseFiles')}</Link>}
          </>
        )}
      </section>
    );
  }

  return (
    <div className="ws-insights">
      <PrintTotals stats={stats} archives={archives} currency={currency} />
      {archives && archives.length > 0 && (
        <>
          <section className="ws-insight-card ws-insight-recent">
            <header>
              <h2>{t('stats.recentPrints')}</h2>
              {visible.includes('archives') && <Link to="/archives">{t('nav.archives')}<ArrowUpRight size={16} aria-hidden /></Link>}
            </header>
            {/* /archives/slim is ordered newest first and includes reprints.
                Rows have no archive id and can outlive the original file. */}
            {archives.slice(0, 5).map((run, index) => (
              <RecentPrint key={run.created_at + ':' + index} run={run}
                printer={printerMap.get(String(run.printer_id))} currency={currency} timeFormat={timeFormat} />
            ))}
          </section>
          {/* The aggregate can cover more runs than a permission-limited
              or truncated log. Never show a partial breakdown as the total. */}
          {archives.length === stats.total_prints && <ByMaterial runs={archives} />}
        </>
      )}
    </div>
  );
}
