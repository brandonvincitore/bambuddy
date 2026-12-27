import { useEffect, useMemo, useRef, useState } from 'react';
import { useInfiniteQuery, useMutation, useQueryClient, type InfiniteData } from '@tanstack/react-query';
import { useLocation, useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { ChevronRight, ClipboardList, History, Plus, X } from 'lucide-react';
import { api, ApiError, type PreparedPrint, type Printer } from '../../../api/client';
import { workshopPageSize, type MakeRequest } from '../../../api/workshop';
import type { TimeFormat } from '../../../utils/date';
import { WorkspaceDialog } from '../WorkspaceDialog';
import { groupRevisions, isOpen, latestResult, sharedPrompt } from './workshopData';
import { Composer, RequestDetail, RequestStatus } from './Requests';
import { ModelDetail, ModelRow } from './ModelHistory';
import { PlateImage } from './Plate';
import './workshop.css';

type Screen = { tab: 'new' } | { tab: 'requests'; id?: string } | { tab: 'history'; id?: string; attempt?: string };

function useWorkshopPages<T extends { printer_id: number; id: string }>(
  name: string, userId: number, printerId: number, load: (printerId: number, offset: number) => Promise<T[]>,
  interval: number, open: boolean, enabled = true,
) {
  const key = [name, userId, printerId, open ? 'detail' : 'summary'];
  const query = useInfiniteQuery({
    queryKey: key,
    queryFn: ({ pageParam }) => load(printerId, pageParam),
    initialPageParam: 0,
    getNextPageParam: (last, pages) => open && last.length === workshopPageSize ? pages.length * workshopPageSize : undefined,
    enabled, retry: false, gcTime: 0,
    refetchInterval: ({ state: { error } }) => error instanceof ApiError && [401, 403, 404].includes(error.status) ? false : interval,
  });
  const items = useMemo(() => {
    const seen = new Set<string>();
    return query.data?.pages.flat().filter(item => {
      if (item.printer_id !== printerId || seen.has(item.id)) return false;
      seen.add(item.id);
      return true;
    }) ?? [];
  }, [query.data, printerId]);
  const denied = query.error instanceof ApiError && [401, 403, 404].includes(query.error.status);
  return { ...query, key, items: enabled && !denied ? items : [] };
}

export function Workshop({ open, setOpen, printer, userId, active, canReview, canRead, archives, timeFormat }: {
  open: boolean; setOpen: (value: boolean) => void; printer: Printer; userId: number; active: PreparedPrint[];
  canReview: boolean; canRead: boolean; archives: boolean; timeFormat: TimeFormat;
}) {
  const { t } = useTranslation();
  const location = useLocation();
  const navigate = useNavigate();
  const client = useQueryClient();
  const [screen, setScreen] = useState<Screen>({ tab: 'new' });
  const [prompt, setPrompt] = useState('');
  const [dismissed, setDismissed] = useState<string>();
  const requests = useWorkshopPages('make-requests', userId, printer.id,
    (id, offset) => api.getMakeRequests(id, offset, !open), open ? 8_000 : 20_000, open);
  const history = useWorkshopPages('workshop-history', userId, printer.id,
    (id, offset) => api.getWorkshopHistory(id, offset, undefined, !open), open ? 20_000 : 60_000, open, canRead);
  const jobs = useMemo(() => groupRevisions(history.items), [history.items]);
  const latest = useMemo(() => latestResult(history.items), [history.items]);
  const pending = requests.items.filter(isOpen);
  const next = pending.find(r => r.status === 'question') ?? pending[0]
    ?? (requests.items[0]?.status === 'failed' ? requests.items[0] : undefined);
  const result = latest?.attempt.id === dismissed ? undefined : latest;
  const ready = requests.items.filter(r => r.status === 'ready').map(r => r.prepared_id).join(',');
  const previous = useRef('');
  useEffect(() => {
    if (ready && previous.current !== ready) {
      void client.invalidateQueries({ queryKey: ['prepared-prints', userId] });
      void client.invalidateQueries({ queryKey: ['workshop-history', userId, printer.id] });
    }
    if (ready) previous.current = ready;
  }, [ready, userId, printer.id, client]);

  useEffect(() => {
    const shared = sharedPrompt(location.hash);
    if (shared === null) return;
    setPrompt(shared);
    setScreen({ tab: 'new' });
    setOpen(true);
    // AuthContext may already have removed a kiosk token from the address.
    navigate({ pathname: location.pathname, search: window.location.search }, { replace: true });
  }, [location, navigate, setOpen]);

  function show(view: Screen) {
    setScreen(view);
    setOpen(true);
  }
  function close() {
    setOpen(false);
    setScreen({ tab: 'new' });
  }
  function record(item: MakeRequest) {
    if (item.printer_id !== printer.id) return;
    client.setQueryData<InfiniteData<MakeRequest[]>>(requests.key, data => {
      if (!data) return { pages: [[item]], pageParams: [0] };
      const exists = data.pages.some(page => page.some(r => r.id === item.id));
      const pages = data.pages.map(page => page.map(r => r.id === item.id ? item : r));
      if (!exists) pages[0] = [item, ...pages[0]];
      return { ...data, pages };
    });
  }
  // Keep submission state across closing the sheet or browsing history so a
  // slow connection cannot turn a second tap into a duplicate request.
  const send = useMutation({
    mutationFn: api.createMakeRequest,
    retry: false,
    networkMode: 'always',
    onSuccess: item => {
      record(item);
      setPrompt('');
      setScreen(current => current.tab === 'new' ? { tab: 'requests', id: item.id } : current);
    },
    onSettled: () => { void client.invalidateQueries({ queryKey: ['make-requests', userId, printer.id] }); },
  });
  const request = screen.tab === 'requests' && requests.items.find(item => item.id === screen.id);
  const revisions = screen.tab === 'history' && jobs.find(group => group.some(item => item.id === screen.id));
  const model = screen.tab === 'history' && revisions && revisions.find(item => item.id === screen.id);
  const prepared = request && history.items.find(item => item.id === request.prepared_id);
  const origin = model && requests.items.find(item => item.id === model.request_id || item.prepared_id === model.id);
  const list = screen.tab === 'requests' ? requests : history;
  const selected = screen.tab !== 'new' && screen.id;
  const title = selected ? t(screen.tab === 'requests' ? 'workshop.requests' : 'workshop.history') : t('workshop.make');
  const select = (id: string) => setScreen({ tab: 'history', id });
  const tabs = [
    { tab: 'new', icon: Plus, label: t('announcements.new') },
    { tab: 'requests', icon: ClipboardList, label: t('workshop.requests') },
    { tab: 'history', icon: History, label: t('workshop.history') },
  ] as const;

  return <>
    {(next || result) && <div className="make-updates">
      {next && <button type="button" aria-haspopup="dialog" onClick={() => show({ tab: 'requests', id: next.id })}>
        <RequestStatus request={next} />
        <span className="make-caption">{next.question || next.progress || next.prompt}</span>
        {pending.length > 1 && <small>+{pending.length - 1}</small>}
        <ChevronRight aria-hidden />
      </button>}
      {result && <div>
        <button type="button" aria-haspopup="dialog"
          onClick={() => show({ tab: 'history', id: result.model.id, attempt: result.attempt.id })}>
          <span className="make-thumb"><PlateImage item={result.model} /></span>
          <span className="make-caption"><b>{t('confirmOutcome.cardPrompt')}</b> {result.model.title}</span>
          <ChevronRight aria-hidden />
        </button>
        <button type="button" aria-label={t('common.dismiss')} onClick={() => setDismissed(result.attempt.id)}><X aria-hidden /></button>
      </div>}
    </div>}
    {open && <WorkspaceDialog title={title + ' · ' + printer.name} close={close} className="make-dialog"
      back={selected ? () => setScreen({ tab: screen.tab }) : undefined}>
      {!selected && <div className="make-tabs">
        {tabs.filter(entry => canRead || entry.tab !== 'history').map(({ tab, label, icon: Icon }) =>
          <button type="button" key={tab} aria-pressed={screen.tab === tab} onClick={() => setScreen({ tab })}>
            <Icon aria-hidden />{label}
            {tab === 'requests' && pending.length > 0 && <small>{pending.length}</small>}
          </button>)}
      </div>}
      {screen.tab === 'new' ? <Composer prompt={prompt} setPrompt={text => { setPrompt(text); send.reset(); }}
        pending={send.isPending} error={send.error}
        submit={source_url => send.mutate({ printer_id: printer.id, prompt: prompt.trim(), source_url })} /> : <>
        {list.isError && <div role="alert" className="make-line">
          {t('common.errorLoading')}
          <button className="make-link" type="button" onClick={() => void list.refetch()}>{t('common.retry')}</button>
        </div>}
        {list.isPending && <p className="make-empty" role="status">{t('common.loading')}</p>}
        {request && <RequestDetail key={request.id + request.event_id + request.status} request={request} active={active}
          canReview={canReview} timeFormat={timeFormat} onUpdate={record}
          prepared={prepared || undefined} select={select} />}
        {model && revisions && screen.tab === 'history' && <ModelDetail item={model} key={model.id} select={select}
          revisions={revisions} active={active} timeFormat={timeFormat} archives={archives} focus={screen.attempt}
          sourceUrl={origin ? origin.source_url : null} />}
        {selected && !request && !model && list.isSuccess && <p role="alert">{t('common.unavailable')}</p>}
        {!selected && list.isSuccess && !list.items.length && <p className="make-empty">
          {t(screen.tab === 'requests' ? 'workshop.noRequests' : 'workshop.noHistory')}
        </p>}
        {!selected && (screen.tab === 'requests' ? requests.items.map(item =>
          <button className="make-row" key={item.id} type="button" onClick={() => show({ tab: 'requests', id: item.id })}>
            <span className="make-row-body">
              <RequestStatus request={item} />
              <b>{item.prompt}</b>
              {(item.question || item.progress) && <small>{item.question || item.progress}</small>}
            </span>
            <ChevronRight aria-hidden />
          </button>)
          : jobs.map(group => <ModelRow key={group[0].job_key} revisions={group} select={select} />))}
        {list.hasNextPage && !request && <button type="button" className="ws-action" disabled={list.isFetching}
          onClick={() => void list.fetchNextPage()}>{t('maintenance.loadMore')}</button>}
      </>}
    </WorkspaceDialog>}
  </>;
}
