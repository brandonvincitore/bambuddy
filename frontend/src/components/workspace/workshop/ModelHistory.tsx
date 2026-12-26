import { useTranslation } from 'react-i18next';
import { AlertTriangle, ChevronDown, ChevronRight, File, FolderOpen, History } from 'lucide-react';
import { Link } from 'react-router-dom';
import type { PreparedPrint } from '../../../api/client';
import type { WorkshopModel } from '../../../api/workshop';
import { formatDateTime, type TimeFormat } from '../../../utils/date';
import { JobFacts } from '../WorkspaceJobs';
import { Attempt } from './Attempts';
import { PlateImage, PlateLinks, PlateThumbnail } from './Plate';
import { Conversation, Source } from './Requests';
import { currentPlate, sourceLink } from './workshopData';

export function ModelRow({ revisions, select }: { revisions: WorkshopModel[]; select: (id: string) => void }) {
  const { t } = useTranslation();
  const item = revisions[0];
  return <button type="button" className="make-row" onClick={() => select(item.id)}>
    <span className="make-thumb"><PlateImage item={item} /></span>
    <span className="make-row-body">
      <b>{item.title}</b>
      <small>{item.revision} · {t('workshop.' + item.state)}</small>
    </span>
    {revisions.length > 1 && <span className="make-versions" title={t('workshop.revisions')}>
      <History aria-label={t('workshop.revisions')} />{revisions.length}
    </span>}
    <ChevronRight aria-hidden />
  </button>;
}

export function ModelDetail({ item, revisions, select, active, timeFormat, archives, focus, sourceUrl }: {
  item: WorkshopModel; revisions: WorkshopModel[]; select: (id: string) => void; active: PreparedPrint[];
  timeFormat: TimeFormat; archives: boolean; focus?: string; sourceUrl: string | null;
}) {
  const { t } = useTranslation();
  const source = sourceLink(item.source)?.href ?? sourceLink(sourceUrl)?.href ?? item.source;
  const attempts = focus ? item.attempts.filter(a => a.id === focus) : item.attempts;
  return <section className="make-detail">
    <div className="make-plate">
      <PlateThumbnail item={item} />
      <div>
        <small>{t('queue.plateNumber', { index: item.plate_id })} · {t('workshop.' + item.state)}</small>
        <h3>{item.title}</h3>
        {focus || revisions.length === 1 ? <b>{item.revision}</b> : <label className="make-revisions">
          <History aria-hidden />{item.revision}<ChevronDown aria-hidden />
          <select aria-label={t('workshop.revisions')} value={item.id} onChange={e => select(e.target.value)}>
            {revisions.map(m => <option key={m.id} value={m.id}>
              {m.revision} · {t('workshop.' + m.state)} · {formatDateTime(m.created_at, timeFormat)}
            </option>)}
          </select>
        </label>}
      </div>
    </div>
    {!focus && <>
      {item.summary && <p>{item.summary}</p>}
      {item.warnings.map((warning, i) => <p className="make-failure" key={i}><AlertTriangle aria-hidden />{warning}</p>)}
      <PlateLinks item={item} review={currentPlate(item, active)} />
      <div className="make-line">
        <Conversation item={item} />
        {source && <Source value={source} />}
      </div>
      <details>
        <summary>{t('fileManager.details.title')}
          {item.alternatives.length > 0 && ' · ' + t('printModal.multiFile.alternatives')}
        </summary>
        <small>{t('preparedReview.atPreparation')} · {formatDateTime(item.created_at, timeFormat)}</small>
        <JobFacts seconds={item.seconds} grams={item.grams} material={item.filament} />
        <Link className="make-link" to={'/files?highlight=' + item.file_id}>
          <FolderOpen aria-hidden />{t('common.viewInFileManager')} #{item.file_id}
        </Link>
        {item.source_file_id != null && <Link className="make-link" to={'/files?highlight=' + item.source_file_id}>
          <File aria-hidden />{t('fileManager.details.source')} #{item.source_file_id}
        </Link>}
        {item.source_files.length > 0 && <ul className="make-files">
          {item.source_files.map((path, i) => <li key={i}><File aria-hidden /><code>{path}</code></li>)}
        </ul>}
        {item.alternatives.length > 0 && <>
          <b>{t('printModal.multiFile.alternatives')}</b>
          <ul>{item.alternatives.map((option, i) => <li key={i}><Source value={option} /></li>)}</ul>
        </>}
      </details>
    </>}
    {attempts.length > 0 && !focus && <h3>{t('workshop.attempts')} · {attempts.length}</h3>}
    {attempts.map(attempt => <Attempt key={attempt.id} attempt={attempt} timeFormat={timeFormat}
      question={item.question} archives={archives} focus={!!focus} />)}
    {focus && <>
      <PlateLinks item={item} review={false} />
      <button type="button" className="make-link" onClick={() => select(item.id)}>
        <History aria-hidden />{t('workshop.history')}<ChevronRight aria-hidden />
      </button>
    </>}
  </section>;
}
