import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Route, Routes } from 'react-router-dom';
import { http, HttpResponse } from 'msw';
import { cleanup, fireEvent, render, screen, waitFor, within } from '../utils';
import { server } from '../mocks/server';
import { api, setAuthToken } from '../../api/client';
import type { MakeRequest, PrintAttempt, WorkshopModel } from '../../api/workshop';
import { Layout } from '../../components/Layout';
import { PrintersPage } from '../../pages/PrintersPage';
import { LoginPage } from '../../pages/LoginPage';
import { ProtectedRoute } from '../../App';

const printer = { id: 1, name: 'Bench H2D', model: 'H2D', is_active: true, serial_number: 'TEST' };
const reader = ['printers:read', 'library:read_own', 'archives:read_own'];
const maker = [...reader, 'library:upload', 'queue:create', 'archives:update_all'];
const root = '/api/v1/library/workshop';
const common = {
  printer_id: printer.id, environment_id: 'd0636a2c-dd85-485e-9ea3-4048882d194f',
  thread_id: 'mcp:thread-1', created_at: '2026-01-01T00:00:00Z',
};
const pending: MakeRequest = {
  ...common, id: 'c4d7380e-1fc2-436f-a6fd-3e475609718a', event_id: 'b484da74-fec9-42e2-928f-b0d6c47ec976',
  status: 'waiting', prompt: 'Make a desk tray', source_url: null, question: null, answers: [],
  updated_at: common.created_at, progress: null, prepared_id: null,
};
const result: PrintAttempt = {
  id: '33406a1d-56a6-455a-b955-e19efb5e3076', archive_id: 74, queue_id: 48, status: 'completed',
  created_at: common.created_at, grams: 86, seconds: 3800, photos: ['file 2.jpg'], failure: null,
  settings: {
    bed_type: 'Textured PEI', ams_mapping: [3], layer_height: 0.2, bed_levelling: 'auto', layer_inspect: true,
    use_ams: true, nozzle_temperature: 218, bed_temperature: 55, user_verdict: 'reject', nozzle_offset_cali: 'off',
  }, feedback: null,
};
const model: WorkshopModel = {
  ...common, id: '33538a48-3ec0-4f55-abd4-013aefbb24f5', title: 'Cable winder', job_key: 'winders',
  file_id: 3, file_hash: '3'.repeat(64), plate_id: 2, revision: 'Textured', state: 'ready', request_id: pending.id,
  source: 'https://makerworld.com/en/models/5', source_file_id: 2, source_files: ['models/winder.scad'],
  alternatives: ['Small body'], summary: 'Five on one plate', warnings: [], preview: 'model', attempts: [],
  question: 'Did all five hinges move freely?', filament: 'PLA', grams: 80, seconds: 3600,
};
const older = { ...model, id: 'fb78b158-9ff1-476c-ab5d-1385b344bdad', state: 'submitted' as const,
  file_id: 8, revision: 'Smooth', attempts: [result] };
const storage = new Map<string, string>();
const { showModal, close } = HTMLDialogElement.prototype;

function home({ permissions = maker, authenticated = true, auth = true, requests = [], history = [], active = [] }: {
  permissions?: string[]; authenticated?: boolean; auth?: boolean;
  requests?: MakeRequest[]; history?: WorkshopModel[]; active?: WorkshopModel[];
} = {}) {
  const user = { id: 7, username: 'maker', is_admin: false, is_active: true, groups: [], permissions };
  if (authenticated) setAuthToken('workshop-test');
  const reads = vi.fn();
  const getPage = (items: MakeRequest[] | WorkshopModel[], url: string) => {
    const params = new URL(url).searchParams;
    const offset = Number(params.get('offset'));
    reads(params.get('printer_id'), offset);
    return HttpResponse.json(items.slice(offset, offset + Number(params.get('limit'))));
  };
  server.use(
    http.get('*/api/v1/auth/status', () => HttpResponse.json({ auth_enabled: auth, requires_setup: false })),
    http.get('/api/v1/auth/me', () => HttpResponse.json(user)),
    http.post('/api/v1/auth/login', () => HttpResponse.json({ access_token: 'workshop-test', user })),
    http.get('/api/v1/settings/spoolman', () => HttpResponse.json({ spoolman_enabled: 'false' })),
    http.get('/api/v1/printers/', () => HttpResponse.json([printer])),
    http.get('/api/v1/printers/1/status', () => HttpResponse.json({
      ...printer, connected: true, state: 'IDLE', ams: [], vt_tray: [], hms_errors: [],
    })),
    http.get('/api/v1/library/prepared-prints', () => HttpResponse.json(active)),
    http.get(root + '/requests', ({ request }) => getPage(requests, request.url)),
    http.get(root + '/history', ({ request }) => getPage(history, request.url)),
  );
  const queue = vi.spyOn(api, 'addToQueue');
  const submit = vi.spyOn(api, 'createMakeRequest');
  const view = render(<Routes>
    <Route path="login" element={<LoginPage />} />
    <Route element={<ProtectedRoute><Layout /></ProtectedRoute>}>
      <Route index element={<PrintersPage />} />
      <Route path="files" element={<div />} />
      <Route path="archives/:id" element={<div />} />
    </Route>
  </Routes>);
  return { ...view, queue, submit, reads };
}

function dialog() {
  return within(screen.getByRole('dialog'));
}
async function make() {
  fireEvent.click(await screen.findByRole('button', { name: 'Make' }));
}

beforeEach(() => {
  vi.stubEnv('VITE_BAMBUDDY_WORKSHOP', '1');
  storage.clear();
  vi.mocked(localStorage.getItem).mockImplementation(key => storage.get(key) ?? null);
  vi.mocked(localStorage.setItem).mockImplementation((key, value) => { storage.set(key, value); });
  HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  HTMLDialogElement.prototype.close = function () { this.open = false; };
});
afterEach(() => {
  cleanup();
  vi.unstubAllEnvs();
  window.history.replaceState({}, '', '/');
  setAuthToken(null);
  Object.assign(HTMLDialogElement.prototype, { showModal, close });
  vi.mocked(localStorage.getItem).mockReset();
  vi.mocked(localStorage.setItem).mockReset();
  vi.restoreAllMocks();
});

describe('Workshop on Home', () => {
  it('leaves Make and its background requests off in a standard build', async () => {
    vi.stubEnv('VITE_BAMBUDDY_WORKSHOP', undefined);
    const { reads } = home();
    await screen.findByRole('button', { name: printer.name });
    expect(screen.queryByRole('button', { name: 'Make' })).toBeNull();
    expect(reads).not.toHaveBeenCalled();
  });

  it.each([{ permissions: reader }, { auth: false }])('requires sign-in and upload permission', async options => {
    const { reads } = home(options);
    await screen.findByRole('button', { name: printer.name });
    expect(screen.queryByRole('button', { name: 'Make' })).toBeNull();
    expect(reads).not.toHaveBeenCalled();
  });

  it('preserves a shared draft through real sign-in and fleet preference, then consumes the fragment without sending', async () => {
    storage.set('workspace:7', 'false');
    storage.set('defaultView', '/archives');
    const prompt = 'Three blue clips https://makerworld.com/en/models/53?x=1&ref=abc';
    window.history.replaceState({}, '', '/#make=' + encodeURIComponent(prompt));
    const { submit, queue } = home({ authenticated: false });
    fireEvent.change(await screen.findByLabelText('Username'), { target: { value: 'maker' } });
    fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'test' } });
    fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    await screen.findByRole('dialog', { name: /Make/ });
    expect(dialog().getByRole('textbox')).toHaveValue(prompt);
    expect(window.location.hash).toBe('');
    expect(storage.get('workspace:7')).toBe('false');
    expect(submit).not.toHaveBeenCalled();
    expect(queue).not.toHaveBeenCalled();
  });

  it('stages only by explicit consent with the active printer and HTTPS source, even without queue access', async () => {
    const requests: MakeRequest[] = [];
    const { queue, submit, reads } = home({ requests, permissions: [...reader, 'library:upload'] });
    const created = vi.fn();
    server.use(http.post(root + '/requests', async ({ request }) => {
      created(await request.json(), request.headers.get('Authorization'));
      requests.unshift(pending);
      return HttpResponse.json(pending);
    }));
    await make();
    const prompt = dialog().getByRole('textbox');
    const prepare = dialog().getByRole('button', { name: 'Prepare & stage' });
    expect(prepare).toBeDisabled();
    fireEvent.change(prompt, { target: { value: 'http://example.com/file' } });
    expect(dialog().getByRole('alert')).toHaveTextContent('HTTPS');
    expect(prepare).toBeDisabled();
    const text = 'Make 5 in blue https://makerworld.com/en/models/53';
    fireEvent.change(prompt, { target: { value: text } });
    expect(dialog().getByText(/Nothing gets queued or printed/)).toBeVisible();
    expect(submit).not.toHaveBeenCalled();
    fireEvent.click(prepare);
    await dialog().findByText('Waiting for your Mac');
    expect(created).toHaveBeenCalledWith({
      printer_id: 1, prompt: text, source_url: 'https://makerworld.com/en/models/53',
    }, 'Bearer workshop-test');
    expect(reads.mock.calls.every(([printerId]) => printerId === '1')).toBe(true);
    expect(queue).not.toHaveBeenCalled();
  });

  it('switches from scoped Home summaries to complete first pages on open', async () => {
    const requests = vi.spyOn(api, 'getMakeRequests');
    const history = vi.spyOn(api, 'getWorkshopHistory');
    home({ history: [older] });
    await screen.findByText('How did it come out?');
    expect(requests).toHaveBeenCalledWith(1, 0, true);
    expect(history).toHaveBeenCalledWith(1, 0, undefined, true);
    await make();
    await waitFor(() => expect(history).toHaveBeenCalledWith(1, 0, undefined, false));
    expect(requests).toHaveBeenCalledWith(1, 0, false);
  });

  it('loads older revisions across page boundaries and keeps a single model row', async () => {
    const history = Array.from({ length: 100 }, (_, i) => ({ ...model, id: 'version-' + i }));
    const { reads } = home({ history: [...history, older] });
    await make();
    fireEvent.click(dialog().getByRole('button', { name: 'Model history' }));
    fireEvent.click(await dialog().findByRole('button', { name: 'Load more' }));
    await waitFor(() => expect(dialog().queryByRole('button', { name: 'Load more' })).toBeNull());
    expect(reads).toHaveBeenCalledWith('1', 100);
    fireEvent.click(dialog().getByRole('button', { name: /Cable winder/ }));
    expect(dialog().getAllByRole('option')).toHaveLength(101);
  });

  it('opens the exact ready request and never advances the queue on view', async () => {
    const { queue } = home({ active: [model], history: [{ ...model, source: 'MakerWorld' }],
      requests: [{ ...pending, status: 'ready', prepared_id: model.id, source_url: model.source }] });
    await make();
    fireEvent.click(dialog().getByRole('button', { name: 'Requests' }));
    fireEvent.click(await dialog().findByText(pending.prompt));
    expect(dialog().getByRole('link', { name: 'Review & Print' })).toHaveAttribute('href', '/files?prepared=' + model.id);
    fireEvent.click(await dialog().findByRole('button', { name: 'Model history' }));
    expect(dialog().getByRole('link', { name: 'makerworld.com' })).toHaveAttribute('href', model.source);
    expect(queue).not.toHaveBeenCalled();
  });

  it('prioritizes a question, replies once to its exact event and confirms cancellation against the new event', async () => {
    const question = { ...pending, id: 'second', status: 'question' as const, question: 'Which width?' };
    const requests: MakeRequest[] = [pending, question];
    const { queue } = home({ requests });
    const posted = vi.fn();
    server.use(http.post(root + '/requests/second/:action', async ({ request, params }) => {
      posted(params.action, await request.json());
      requests[1] = { ...question, question: null, status: params.action === 'reply' ? 'working' : 'cancelled',
        event_id: 'new-event', answers: [{ question: 'Which width?', answer: '22 mm' }], updated_at: new Date().toISOString() };
      return HttpResponse.json(requests[1]);
    }));
    fireEvent.click(await screen.findByText('Which width?'));
    expect(await dialog().findByRole('link', { name: 'Open in T3' })).toHaveAttribute('href',
      'https://app.t3.codes/threads/' + common.environment_id + '/mcp%3Athread-1');
    const reply = dialog().getByRole('button', { name: 'Send reply' });
    expect(reply).toBeDisabled();
    fireEvent.change(dialog().getByRole('textbox'), { target: { value: '22 mm' } });
    fireEvent.click(reply);
    await dialog().findByText('Preparing');
    expect(posted).toHaveBeenCalledWith('reply', { event_id: question.event_id, answer: '22 mm' });
    expect(dialog().queryByRole('button', { name: 'Retry' })).toBeNull();
    fireEvent.click(dialog().getByRole('button', { name: 'Cancel request' }));
    expect(posted).toHaveBeenCalledTimes(1);
    fireEvent.click(dialog().getByRole('button', { name: 'Cancel request' }));
    await dialog().findByText('Cancelled');
    expect(posted).toHaveBeenCalledWith('cancel', { event_id: 'new-event' });
    expect(queue).not.toHaveBeenCalled();
  });

  it('retries a failed request and never falls back to a similar ready plate', async () => {
    const requests: MakeRequest[] = [{ ...pending, status: 'failed' }];
    const { queue } = home({ requests, active: [model] });
    const retry = vi.fn();
    server.use(http.post(root + '/requests/:id/retry', async ({ request }) => {
      retry(await request.json());
      requests[0] = { ...pending, status: 'ready', prepared_id: older.id };
      return HttpResponse.json(requests[0]);
    }));
    fireEvent.click(await screen.findByText('Preparation failed'));
    fireEvent.click(await dialog().findByRole('button', { name: 'Retry' }));
    expect(await dialog().findByText(/no longer available/)).toBeVisible();
    expect(retry).toHaveBeenCalledWith({ event_id: pending.event_id });
    expect(dialog().queryByRole('link', { name: 'Review & Print' })).toBeNull();
    expect(queue).not.toHaveBeenCalled();
  });

  it('groups revisions, guards the exact prepared link and shows the selected revision’s actual settings and files', async () => {
    const other = { ...model, id: 'other', printer_id: 2, title: 'Wrong printer' };
    const { queue } = home({ history: [other, model, older], active: [model] });
    await make();
    fireEvent.click(dialog().getByRole('button', { name: 'Model history' }));
    fireEvent.click(await dialog().findByRole('button', { name: /Cable winder/ }));
    expect(dialog().getByRole('link', { name: 'Review & Print' })).toHaveAttribute('href', '/files?prepared=' + model.id);
    expect(dialog().getByRole('link', { name: 'Make changes' }).getAttribute('href')).toContain(model.id);
    expect(dialog().getByText('models/winder.scad')).toBeInTheDocument();
    expect(dialog().getByText('Small body')).toBeInTheDocument();
    expect(dialog().queryByText('Wrong printer')).toBeNull();
    fireEvent.change(dialog().getByRole('combobox', { name: 'Revisions' }), { target: { value: older.id } });
    expect(dialog().queryByRole('link', { name: 'Review & Print' })).toBeNull();
    expect(dialog().getByRole('link', { name: 'Make changes' }).getAttribute('href')).toContain(older.id);
    expect(dialog().getByText('86 g')).toBeInTheDocument();
    expect(dialog().getByText('0.2 mm')).toBeInTheDocument();
    for (const label of ['218 °C', '55 °C', 'Bed levelling', 'Auto', 'Rejected', 'Nozzle offset calibration', 'Use AMS']) {
      expect(dialog().getByText(label)).toBeInTheDocument();
    }
    expect(dialog().getByText('A4')).toBeInTheDocument();
    expect(dialog().getByRole('link', { name: 'View archive' })).toHaveAttribute('href', '/archives/74');
    expect(queue).not.toHaveBeenCalled();
  });

  it('attaches a photo and feedback to the same attempt and removes its Home prompt after saving', async () => {
    const history = [{ ...older, attempts: [{ ...result }] }];
    let upload: URL | undefined;
    const feedback = vi.fn();
    server.use(
      http.post('/api/v1/archives/74/photos', ({ request }) => {
        upload = new URL(request.url);
        history[0].attempts[0].photos = ['new.jpg'];
        return HttpResponse.json({ filename: 'new.jpg', photos: ['new.jpg'] });
      }),
      http.put(root + '/attempts/:id/feedback', async ({ request, params }) => {
        const body = await request.json() as { rating: 'issues'; notes: string };
        feedback(params.id, body);
        const saved = { ...body, updated_at: common.created_at };
        history[0].attempts[0].feedback = saved;
        return HttpResponse.json(saved);
      }),
    );
    home({ history });
    fireEvent.click(await screen.findByText('How did it come out?'));
    expect(await dialog().findByText(model.question!)).toBeVisible();
    expect(dialog().getByRole('img')).toHaveAttribute('src', '/api/v1/archives/74/photos/file%202.jpg');
    fireEvent.change(dialog().getByLabelText('Add photo', { selector: 'input' }), {
      target: { files: [new File(['sample'], 'finish.png', { type: 'image/png' })] },
    });
    await waitFor(() => expect(upload?.searchParams.get('attempt_id')).toBe(result.id));
    fireEvent.click(dialog().getByRole('button', { name: 'Some issues' }));
    fireEvent.change(dialog().getByRole('textbox'), { target: { value: 'The hinge binds.' } });
    fireEvent.click(dialog().getByRole('button', { name: 'Save' }));
    await dialog().findByRole('button', { name: 'Edit' });
    expect(feedback).toHaveBeenCalledWith(result.id, { rating: 'issues', notes: 'The hinge binds.' });
    expect(screen.queryByText('How did it come out?')).toBeNull();
  });
});
