import { useMemo } from 'react';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { ArrowUpRight, ChevronRight, CircleCheck, CircleStop, Clock3, Disc3,
  FolderOpen, History, Layers, ListChecks, Upload } from 'lucide-react';
import { api, type Archive, type Printer, type PrintQueueItem, type PrinterStatus, type QueuePreheat } from '../../api/client';
import { PreheatTemperatures } from '../QueuePreheat';
import { formatCountdown, preheatProgress, preheatStageLabel, preheatTimedOutText } from '../../utils/queuePreheat';
import { formatDateTime, formatDuration, formatRelativeTime, type TimeFormat } from '../../utils/date';
import { useAuth } from '../../contexts/AuthContext';
import { isFutureScheduled } from '../../utils/queueOrder';
import { formatWaitingReason, isBusyOnlyWaitingReason } from '../../utils/waitingReason';
import { getPrinterImage } from '../../utils/printer';
import { queueItemDisplayName } from '../../utils/queueItemName';
import { queueItemThumbnailUrl } from '../../utils/queueItemThumbnail';

export function PrintPreparation({ preheat, temperatures, soakLeft }: {
  preheat: QueuePreheat; temperatures: PrinterStatus['temperatures'] | undefined; soakLeft: number | null;
}) {
  const { t } = useTranslation();
  const note = preheatTimedOutText(preheat, t);
  return <div className="ws-job-details ws-heat">
    {preheat.job_name && <h2 title={preheat.job_name}>{preheat.job_name}</h2>}
    <progress max={100} value={preheatProgress(preheat, temperatures, soakLeft)} aria-label={preheatStageLabel(preheat, t)} />
    {note ? <p className="ws-attention">{note}</p> :
      <PreheatTemperatures preheat={preheat} temperatures={temperatures} />}
    {soakLeft != null && <strong>{t('printers.queuePreheat.soakLeft', { time: formatCountdown(soakLeft) })}</strong>}
  </div>;
}

export function JobFacts({ seconds, grams, material }: {
  seconds?: number | null; grams?: number | null; material?: string | null;
}) {
  return <span className="ws-job-facts">
    {seconds != null && seconds > 0 && <span><Clock3 />{formatDuration(seconds)}</span>}
    {grams != null && grams > 0 && <span><Disc3 />{Math.round(grams)} g</span>}
    {material && <span>{material}</span>}
  </span>;
}

function RecentPrint({ job, timeFormat }: { job: Archive; timeFormat: TimeFormat }) {
  const { t } = useTranslation();
  // Thumbnail URLs contain a cache buster. Keep the image stable across telemetry updates.
  const thumbnail = useMemo(() => job.thumbnail_path && api.getArchiveThumbnail(job.id), [job.id, job.thumbnail_path]);
  const complete = job.status === 'completed';
  const name = job.print_name || job.filename;
  const result = complete && job.user_verdict === 'reject' ? t('editArchive.verdicts.reject') :
    complete && job.user_verdict === 'good' ? t('editArchive.verdicts.good') :
    complete ? t('archives.status.completed') :
    job.status === 'failed' ? t('archives.status.failed') : t('archives.status.stopped');
  return <Link className="ws-recent" to={`/archives/${job.id}${job.run_id != null ? '?run=' + job.run_id : ''}`}>
    {thumbnail ? <img alt="" src={thumbnail} /> : <History />}
    <span className="ws-recent-body">
      <span className="ws-recent-caption">
        {complete && job.user_verdict !== 'reject' ? <CircleCheck /> : <CircleStop className="ws-attention" />}
        {result}{job.completed_at && ' · ' + formatRelativeTime(job.completed_at, timeFormat, t)}
      </span>
      <b title={name}>{name}</b>
      <JobFacts seconds={job.actual_time_seconds} grams={job.filament_used_grams} material={job.filament_type} />
    </span>
    <ChevronRight />
  </Link>;
}

export function Standby({ printer, heading, browse, upload, manage, last, reviewRequested, timeFormat }: {
  printer: Printer;
  heading: string;
  browse: boolean;
  upload?: () => void;
  manage?: () => void;
  last?: Archive;
  reviewRequested: boolean;
  timeFormat: TimeFormat;
}) {
  const { t } = useTranslation();
  return <div className="ws-standby">
    <div className="ws-ready">
      <div className="ws-machine"><img alt="" src={getPrinterImage(printer.model)} /></div>
      <div>
        <h2>{heading}</h2>
        <div className="ws-start">
          {upload && <button className="ws-primary ws-action" onClick={upload}><Upload />{t('workspace.upload')}</button>}
          {browse && <Link className="ws-action" to="/files"><FolderOpen />{t('settings.libraryBadge')}</Link>}
          {manage && <button className="ws-action" onClick={manage}>{t('workspace.manage')}</button>}
        </div>
      </div>
    </div>
    {last && ['completed', 'failed', 'cancelled', 'stopped'].includes(last.status) &&
      <RecentPrint job={last} timeFormat={timeFormat} />}
    {reviewRequested && last && <button type="button" className="ws-review-print"
      onClick={() => window.dispatchEvent(new CustomEvent('print-confirm-request', {
        detail: { archive_id: last.id, run_id: last.run_id },
      }))}>
      {t('confirmOutcome.cardPrompt')}<ChevronRight aria-hidden />
    </button>}
  </div>;
}

export function UpNext({ item, automatic, alternative, fallback, timeFormat }: {
  item?: PrintQueueItem;
  automatic: boolean;
  timeFormat: TimeFormat;
  alternative?: NonNullable<PrintQueueItem['variants']>[number];
  fallback: string;
}) {
  const { t } = useTranslation();
  const { hasAnyPermission } = useAuth();
  // Until dispatch the estimates and thumbnail on a multi-model job
  // may describe another printer's file. Only its specific material is known.
  const url = useMemo(() => item && !alternative && queueItemThumbnailUrl(item), [item, alternative]);
  const name = item ? alternative?.filename ?? queueItemDisplayName(item) : fallback;
  const manual = item?.manual_start && t(hasAnyPermission('queue:update_all', 'queue:start_unreviewed')
    ? 'queue.bulkEdit.staged' : 'queue.badges.awaitingReview');
  const scheduled = item && isFutureScheduled(item) && formatDateTime(item.scheduled_time, timeFormat);
  const reason = item?.waiting_reason && !isBusyOnlyWaitingReason(item.waiting_reason) &&
    formatWaitingReason(item.waiting_reason, t);
  const notice = [manual, scheduled, reason].filter(Boolean).join(' · ') || (item && !automatic ? fallback : '');
  return <Link to="/queue?tab=queue" className="ws-next">
    {url ? <img alt="" src={url} /> :
      <span className="ws-next-glyph">{item ? <Layers /> : <ListChecks />}</span>}
    <div>
      <b title={name}>{name}</b>
      {notice ? <small className="ws-hold" title={notice}>{notice}</small> :
        alternative ? <JobFacts material={alternative.required_filament_types?.join(', ')} /> :
        item ? <JobFacts seconds={item.print_time_seconds} grams={item.filament_used_grams}
        material={item.required_filament_types?.join(', ')} /> :
        <small>{t('nav.queue')} <ArrowUpRight /></small>}
    </div><ChevronRight />
  </Link>;
}
