import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { ArrowUpRight, Check, CircleAlert, Clock3, History, Layers, Link2, MessageCircleQuestion,
  Monitor, Send, ShieldCheck, Undo2, X } from 'lucide-react';
import { api, ApiError, type PreparedPrint } from '../../../api/client';
import type { MakeRequest, RequestAction, WorkshopModel } from '../../../api/workshop';
import { conversationUrl } from '../../../utils/preparedPrint';
import { formatDateTime, type TimeFormat } from '../../../utils/date';
import { canRetry, currentPlate, draftSource, isOpen, sourceLink } from './workshopData';
import { PlateLinks, PlateThumbnail } from './Plate';

const icons = {
  waiting: Clock3, sent: Monitor, working: Layers, question: MessageCircleQuestion,
  ready: Check, failed: CircleAlert, cancelled: X,
};

export function RequestStatus({ request }: { request: MakeRequest }) {
  const { t } = useTranslation();
  const Icon = icons[request.status];
  return <span className="make-status" data-state={request.status}>
    <Icon aria-hidden />{t('workshop.' + request.status)}
  </span>;
}

export function Source({ value }: { value: string }) {
  const link = sourceLink(value);
  return link ? <a className="make-link" href={link.href} title={link.href} target="_blank" rel="noopener noreferrer">
    <Link2 aria-hidden />{link.hostname}<ArrowUpRight aria-hidden />
  </a> : <span>{value}</span>;
}

export function Conversation({ item }: { item: Pick<MakeRequest, 'environment_id' | 'thread_id'> }) {
  const { t } = useTranslation();
  const href = conversationUrl(item);
  return href && <a className="make-link" target="_blank" rel="noopener noreferrer" href={href}>
    {t('workshop.conversation')}<ArrowUpRight aria-hidden />
  </a>;
}

export function Composer({ prompt, setPrompt, pending, error, submit }: {
  prompt: string; setPrompt: (text: string) => void; pending: boolean; error: Error | null; submit: (source?: string) => void;
}) {
  const { t } = useTranslation();
  const source = draftSource(prompt);
  const valid = prompt.trim().length > 0 && prompt.length <= 2000 && source !== null;
  return <form className="make-compose" onSubmit={e => {
    e.preventDefault();
    if (valid && !pending) submit(source?.href);
  }}>
    <label className="make-prompt">
      <span>{t('workshop.prompt')}</span>
      <textarea rows={4} placeholder={t('workshop.hint')} value={prompt} maxLength={2000}
        disabled={pending} aria-invalid={source === null || prompt.length > 2000}
        onChange={e => setPrompt(e.target.value)} />
    </label>
    <div className="make-count">
      {source === null ? <span role="alert">{t('workshop.https')}</span> :
        source && <span><Link2 aria-hidden />{source.hostname}</span>}
      <small>{prompt.length} / 2000</small>
    </div>
    <div className="make-consent"><ShieldCheck aria-hidden /><p>{t('workshop.scope')}</p></div>
    {error && <p role="alert">{error instanceof ApiError && error.status < 500
      ? error.message : t('workshop.unconfirmed')}</p>}
    <button type="submit" className="ws-action ws-primary" disabled={!valid || pending}>
      <Layers aria-hidden />{t(pending ? 'common.saving' : 'workshop.prepare')}
    </button>
  </form>;
}

export function RequestDetail({ request, active, canReview, onUpdate, timeFormat, prepared, select }: {
  prepared?: WorkshopModel; select: (id: string) => void;
  request: MakeRequest; active: PreparedPrint[]; canReview: boolean; onUpdate: (item: MakeRequest) => void; timeFormat: TimeFormat;
}) {
  const { t } = useTranslation();
  const client = useQueryClient();
  const [answer, setAnswer] = useState('');
  const [confirm, setConfirm] = useState(false);
  const change = useMutation({
    mutationFn: (action: RequestAction) => api.updateMakeRequest(request, action),
    onSuccess: item => {
      setAnswer('');
      setConfirm(false);
      onUpdate(item);
    },
    onSettled: () => { void client.invalidateQueries({ queryKey: ['make-requests'] }); },
    retry: false, networkMode: 'always',
  });
  const plate = request.status === 'ready' && canReview && (!prepared || currentPlate(prepared, active))
    && active.find(p => p.id === request.prepared_id && p.printer_id === request.printer_id);
  const retry = canRetry(request, Date.now());
  return <section className="make-detail">
    <div className="make-line" role="status">
      <RequestStatus request={request} />
      <small>{formatDateTime(request.updated_at, timeFormat)}</small>
    </div>
    {request.progress && <p className="make-progress">{request.progress}</p>}
    <p className="make-brief">{request.prompt}</p>
    {request.source_url && <Source value={request.source_url} />}
    {request.answers.map((turn, index) => <div key={index} className="make-answer">
      <b>{turn.question}</b><p>{turn.answer}</p>
    </div>)}
    {request.status === 'question' && <form onSubmit={e => {
      e.preventDefault();
      if (answer.trim() && !change.isPending) change.mutate({ action: 'reply', answer: answer.trim() });
    }}>
      <label className="make-prompt">
        <span>{request.question}</span>
        <textarea rows={2} value={answer} maxLength={1500} disabled={change.isPending}
          onChange={e => setAnswer(e.target.value)} />
      </label>
      <button className="ws-action ws-primary" disabled={change.isPending || !answer.trim()}>
        <Send aria-hidden />{t('workshop.reply')}
      </button>
    </form>}
    {plate && <>
      <div className="make-plate"><PlateThumbnail item={plate} /><div><b>{plate.title}</b><p>{plate.revision}</p></div></div>
      <PlateLinks item={plate} review />
    </>}
    {!plate && canReview && request.status === 'ready' && <p className="make-muted">{t('preparedReview.unavailable')}</p>}
    {change.isError && <p role="alert">{change.error instanceof ApiError ? change.error.message : t('common.error')}</p>}
    {confirm && isOpen(request) && <div className="make-confirm">
      <p>{t('workshop.cancelHint')}</p>
      <div className="make-actions">
        <button className="ws-action" type="button" onClick={() => setConfirm(false)}>{t('common.back')}</button>
        <button className="ws-action ws-stop" type="button" disabled={change.isPending}
          onClick={() => change.mutate({ action: 'cancel' })}>{t('workshop.cancel')}</button>
      </div>
    </div>}
    <div className="make-foot">
      <Conversation item={request} />
      {prepared && <button type="button" className="make-link" onClick={() => select(prepared.id)}>
        <History aria-hidden />{t('workshop.history')}
      </button>}
      {!confirm && retry && <button className="make-link" type="button" disabled={change.isPending}
        onClick={() => change.mutate({ action: 'retry' })}><Undo2 aria-hidden />{t('common.retry')}</button>}
      {!confirm && isOpen(request) && <button type="button" className="make-quiet" disabled={change.isPending}
        onClick={() => setConfirm(true)}>{t('workshop.cancel')}</button>}
    </div>
  </section>;
}
