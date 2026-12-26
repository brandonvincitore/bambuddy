import { useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Camera, Check, ChevronRight, CircleAlert, PencilRuler, ThumbsUp } from 'lucide-react';
import { Link } from 'react-router-dom';
import type { TFunction } from 'i18next';
import { useTranslation } from 'react-i18next';
import { api, ApiError } from '../../../api/client';
import type { AttemptFeedback, PrintAttempt } from '../../../api/workshop';
import { useAuth } from '../../../contexts/AuthContext';
import { formatDateTime, type TimeFormat } from '../../../utils/date';
import { WorkspaceDialog } from '../WorkspaceDialog';
import { JobFacts } from '../WorkspaceJobs';
import { formatSlotLabel } from '../../../utils/amsHelpers';
import { locateTray } from '../../../utils/trayIds';
import { isFinished } from './workshopData';

const ratings = { great: ThumbsUp, issues: CircleAlert, redesign: PencilRuler };
type Rating = AttemptFeedback['rating'];

function Feedback({ attempt, question }: { attempt: PrintAttempt; question: string | null }) {
  const { t } = useTranslation();
  const client = useQueryClient();
  const [edit, setEdit] = useState(false);
  const [rating, setRating] = useState<Rating>();
  const [notes, setNotes] = useState('');
  const save = useMutation({
    mutationFn: (value: Rating) => api.saveAttemptFeedback(attempt.id, { rating: value, notes: notes.trim() }),
    onSuccess: async () => {
      await client.invalidateQueries({ queryKey: ['workshop-history'] });
      setEdit(false);
    },
  });
  const feedback = attempt.feedback;
  if (feedback && !edit) return <div className="make-verdict">
    <div className="make-line">
      <b><Check aria-hidden />{t('workshop.' + feedback.rating)}</b>
      <button className="make-link" type="button" onClick={() => {
        setRating(feedback.rating);
        setNotes(feedback.notes);
        setEdit(true);
      }}>{t('common.edit')}</button>
    </div>
    {feedback.notes && <p>{feedback.notes}</p>}
  </div>;

  return <form className="make-feedback" onSubmit={e => {
    e.preventDefault();
    if (rating && !save.isPending) save.mutate(rating);
  }}>
    <fieldset disabled={save.isPending}>
      <legend>{question || t('confirmOutcome.cardPrompt')}</legend>
      <div className="make-ratings">
        {(Object.keys(ratings) as Rating[]).map(value => {
          const Icon = ratings[value];
          return <button key={value} type="button" aria-pressed={value === rating} onClick={() => setRating(value)}>
            <Icon aria-hidden />{t('workshop.' + value)}
          </button>;
        })}
      </div>
      {rating && <>
        <label className="make-prompt">
          {t('editArchive.notes')} · {t('common.optional')}
          <textarea rows={2} placeholder={t('fileManager.details.notesPlaceholder')} maxLength={1500}
            value={notes} onChange={e => setNotes(e.target.value)} />
        </label>
        {save.isError && <p role="alert">{save.error instanceof ApiError ? save.error.message : t('confirmOutcome.saveFailed')}</p>}
        <div className="make-actions">
          {edit && <button type="button" className="ws-action" onClick={() => setEdit(false)}>{t('common.cancel')}</button>}
          <button className="ws-action ws-primary">{t(save.isPending ? 'common.saving' : 'common.save')}</button>
        </div>
      </>}
    </fieldset>
  </form>;
}

function ArchiveMedia({ id, photos, attemptId }: { id: number; photos: string[]; attemptId: string }) {
  const { t } = useTranslation();
  const { hasPermission, user, canModify } = useAuth();
  const client = useQueryClient();
  const file = useRef<HTMLInputElement>(null);
  const [photo, setPhoto] = useState<string>();
  const archive = useQuery({
    queryKey: ['workshop-archive-owner', user?.id, id],
    queryFn: () => api.getArchive(id),
    enabled: !hasPermission('archives:update_all') && hasPermission('archives:update_own'),
    retry: false, gcTime: 0,
  });
  const upload = useMutation({
    mutationFn: (image: File) => api.uploadArchivePhoto(id, image, attemptId),
    onSuccess: async () => {
      void client.invalidateQueries({ queryKey: ['archives'] });
      void client.invalidateQueries({ queryKey: ['archive', id] });
      await client.invalidateQueries({ queryKey: ['workshop-history'] });
    },
  });
  return <>
    {photos.length > 0 && <div className="make-photos">
      {photos.map((name, index) => <button type="button" key={name} aria-haspopup="dialog" onClick={() => setPhoto(name)}>
        <img loading="lazy" src={api.getArchivePhotoUrl(id, name)}
          alt={t('photoGallery.photoOf', { current: index + 1, total: photos.length })} />
      </button>)}
    </div>}
    {photo && <WorkspaceDialog title={t('fileManager.details.photos')} className="make-photo" close={() => setPhoto(undefined)}>
      <img src={api.getArchivePhotoUrl(id, photo)} alt={photo} />
    </WorkspaceDialog>}
    <div className="make-line">
      <Link className="make-link" to={'/archives/' + id}>{t('common.viewArchive')}<ChevronRight aria-hidden /></Link>
      {canModify('archives', 'update', archive.data?.created_by_id) && <>
        <input type="file" hidden ref={file} accept="image/jpeg,image/png,image/webp"
          aria-label={t('fileManager.details.addPhoto')} onChange={e => {
            const image = e.target.files?.[0];
            if (image) upload.mutate(image);
            e.target.value = '';
          }} />
        <button type="button" className="make-link" disabled={upload.isPending} onClick={() => file.current?.click()}>
          <Camera aria-hidden />{t(upload.isPending ? 'common.uploading' : 'fileManager.details.addPhoto')}
        </button>
      </>}
    </div>
    {upload.isError && <p role="alert">{t('common.uploadFailed')}</p>}
  </>;
}

const settings: Record<string, string> = {
  ams_mapping: 'printModal.filamentMapping', layer_height: 'archivePage.layerHeight',
  bed_type: 'archivePage.bedType', nozzle_diameter: 'archivePage.nozzle', filament_type: 'ams.filamentType',
  bed_levelling: 'queue.bulkEdit.bedLevelling', flow_cali: 'queue.bulkEdit.flowCalibration',
  layer_inspect: 'queue.bulkEdit.layerInspection', timelapse: 'queue.bulkEdit.timelapse',
  use_ams: 'queue.bulkEdit.useAms', vibration_cali: 'queue.bulkEdit.vibrationCalibration',
  nozzle_offset_cali: 'queue.bulkEdit.nozzleOffsetCali', bed_temperature: 'settings.metricsBedTemp',
  nozzle_temperature: 'settings.metricsNozzleTemp', user_verdict: 'editArchive.userVerdict',
  confirm_outcome: 'queue.bulkEdit.confirmOutcome',
};

function settingValue(value: unknown): string {
  if (Array.isArray(value)) return value.map(settingValue).join(', ');
  if (value && typeof value === 'object') return JSON.stringify(value);
  return String(value ?? '—');
}

function settingDisplay(name: string, value: unknown, t: TFunction) {
  if (typeof value === 'boolean') return t(value ? 'common.on' : 'common.off');
  if (name === 'user_verdict' && (value === 'good' || value === 'reject')) return t('editArchive.verdicts.' + value);
  if (['bed_levelling', 'flow_cali', 'nozzle_offset_cali'].includes(name) &&
      (value === 'on' || value === 'off' || value === 'auto')) return t(`settings.calibrationMode_${value}`);
  if (['bed_temperature', 'nozzle_temperature'].includes(name) && /^-?\d+(\.\d+)?$/.test(String(value))) {
    return value + ' °C';
  }
  if (name === 'ams_mapping' && Array.isArray(value)) {
    return value.map(tray => {
      const slot = locateTray(null, tray);
      return slot ? formatSlotLabel(slot[0], slot[1], slot[0] >= 128, false) : settingValue(tray);
    }).join(', ');
  }
  if (['layer_height', 'nozzle_diameter'].includes(name) && typeof value === 'number') return value + ' mm';
  return settingValue(value);
}

export function Attempt({ attempt, timeFormat, question, archives, focus }: {
  attempt: PrintAttempt; timeFormat: TimeFormat; question: string | null; archives: boolean; focus: boolean;
}) {
  const { t } = useTranslation();
  const status = attempt.status.toLowerCase();
  const facts = Object.entries(attempt.settings).filter(([, value]) => value != null);
  const feedback = (attempt.feedback || isFinished(attempt)) && <Feedback attempt={attempt} question={question} />;
  return <section className="make-attempt">
    <div className="make-line">
      <b>{t(['queue.status.' + status, 'archives.status.' + status, 'editArchive.statuses.' + status, 'queue.summary.' + status], { defaultValue: attempt.status })}</b>
      <small>{formatDateTime(attempt.created_at, timeFormat)}</small>
    </div>
    <JobFacts seconds={attempt.seconds} grams={attempt.grams} />
    {attempt.failure && <p className="make-failure">{attempt.failure}</p>}
    {focus && feedback}
    {facts.length > 0 && <details>
      <summary>{t('printModal.printSettings')}</summary>
      <dl>{facts.map(([name, value]) => <div key={name}>
        <dt>{Object.hasOwn(settings, name) ? t(settings[name]) : name.replaceAll('_', ' ')}</dt>
        <dd>{settingDisplay(name, value, t)}</dd>
      </div>)}</dl>
    </details>}
    {archives && attempt.archive_id != null && <ArchiveMedia id={attempt.archive_id} attemptId={attempt.id} photos={attempt.photos} />}
    {!focus && feedback}
  </section>;
}
