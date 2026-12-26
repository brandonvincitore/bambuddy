import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Outlet, Route, Routes } from 'react-router-dom';
import { http, HttpResponse } from 'msw';
import { cleanup, fireEvent, render, screen, waitFor, within } from '../utils';
import { server } from '../mocks/server';
import { api, setAuthToken, type PreparedPrint } from '../../api/client';
import { FileManagerPage } from '../../pages/FileManagerPage';

vi.mock('../../components/ModelViewer', () => ({
  ModelViewer: ({ url }: { url: string }) => <div data-testid="model" data-url={url} />,
}));

const handoff: PreparedPrint = {
  id: 'c665cd38-0fc4-4f10-b787-ca87ec847bab', file_id: 37, file_hash: 'a'.repeat(64),
  title: 'Cable winders', job_key: 'winders', revision: 'Textured', printer_id: 2, plate_id: 3,
  created_at: '2026-12-24T06:00:00Z', preview: 'model', source: 'MakerWorld', source_file_id: 35,
  thread_id: '42', environment_id: '5e06ef3e-e7bb-48d0-8bd7-fc2281a35b0d',
  summary: 'Five winders on one plate.', warnings: ['Test each hinge after cooling.'],
  seconds: 28980, grams: 216.61, filament: 'Blue PLA · A4',
};
const printer = { id: 2, name: 'Bench H2D', model: 'H2D', is_active: true };
const file = {
  id: 37, filename: 'Textured.3mf', file_hash: handoff.file_hash, file_type: 'gcode.3mf',
  sliced_for_model: 'H2D', variant_group_id: 5,
};
const plates = [{ index: 1, name: 'Other plate' }, { index: 3, name: 'Textured' }];

function openReview(id = handoff.id) {
  window.history.replaceState({}, '', '/files?prepared=' + id);
  return render(
    <Routes>
      <Route element={<Outlet context={{ active: true, visible: ['files'] }} />}>
        <Route path="*" element={<FileManagerPage />} />
      </Route>
    </Routes>,
  );
}

const { showModal, close } = HTMLDialogElement.prototype;
beforeEach(() => {
  HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  HTMLDialogElement.prototype.close = function () { this.open = false; };
  vi.mocked(localStorage.getItem).mockReturnValue(null);
  server.use(
    http.get('/api/v1/library/prepared-prints/:id', () => HttpResponse.json(handoff)),
    http.get('/api/v1/library/files', () => HttpResponse.json([])),
    http.get('/api/v1/library/files/37', () => HttpResponse.json(file)),
    http.get('/api/v1/library/files/37/plates', () => HttpResponse.json({ is_multi_plate: true, plates })),
    http.get('/api/v1/library/files/37/filament-requirements', () => HttpResponse.json({ filaments: [
      { slot_id: 1, type: 'PLA', color: '#0000FF', tray_info_idx: 'GFA00', used_grams: 216.61 },
    ] })),
    http.get('/api/v1/library/files/37/model-preview', () => HttpResponse.json({ plates })),
    http.get('/api/v1/printers/', () => HttpResponse.json([{ ...printer, id: 1, name: 'Other' }, printer])),
    http.get('/api/v1/printers/2/status', () => HttpResponse.json({
      ...printer, state: 'IDLE', connected: true, vt_tray: [],
      ams: [{ id: 0, tray: [{ id: 3, tray_type: 'PLA', tray_color: '0000FFFF', tray_info_idx: 'GFA00' }] }],
    })),
    http.get('/api/v1/printers/2/inventory-remain', () => HttpResponse.json({
      inventory_remain_g: { 3: 712 }, slot_materials: [],
    })),
    http.post('/api/v1/queue/', () => HttpResponse.json({ id: 10 })),
  );
});

afterEach(() => {
  cleanup();
  setAuthToken(null);
  window.history.replaceState({}, '', '/');
  Object.assign(HTMLDialogElement.prototype, { showModal, close });
  vi.restoreAllMocks();
});

describe('Prepared print link', () => {
  it('reviews only the requested plate and destination and never dispatches or dismisses on open, reload or cancel', async () => {
    const queue = vi.spyOn(api, 'addToQueue');
    const dismiss = vi.spyOn(api, 'dismissPreparedPrint');
    const load = vi.spyOn(api, 'getPreparedPrint');
    const { unmount } = openReview();
    await screen.findByText(handoff.title);
    unmount();
    openReview();
    const dialog = await screen.findByRole('dialog', { name: /Print.*Cable winders/ });
    expect(load).toHaveBeenCalledTimes(2);
    expect(within(dialog).getByText(handoff.warnings[0])).toBeVisible();
    expect(within(dialog).getByText(/8h 3m.*216.61 g.*Blue PLA/)).toBeVisible();
    expect(within(dialog).getByRole('link', { name: 'Make changes' }).getAttribute('href')).toContain(handoff.environment_id);
    expect(await within(dialog).findByText(printer.name)).toBeVisible();
    expect(within(dialog).queryByText('Other plate')).not.toBeInTheDocument();
    expect(within(dialog).queryByLabelText('Quantity')).not.toBeInTheDocument();
    const mapping = await within(dialog).findByRole('button', { name: /Filament Mapping.*A4/ });
    expect(mapping).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(mapping);
    expect(await within(dialog).findByRole('combobox', { name: /Printer slot for PLA/ })).toHaveTextContent('A4');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Print preview' }));
    expect(await screen.findByTestId('model')).toHaveAttribute('data-url', '/api/v1/library/files/37/model-preview?plate=3&view=model');
    fireEvent.click(within(screen.getByRole('dialog', { name: handoff.title })).getByRole('button', { name: 'Close' }));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(location.search).toBe(''));
    expect(queue).not.toHaveBeenCalled();
    expect(dismiss).not.toHaveBeenCalled();
  });

  it('submits once on explicit approval, with the server-checked handoff and original file, plate and printer', async () => {
    const queue = vi.spyOn(api, 'addToQueue');
    const batch = vi.spyOn(api, 'createBatch');
    openReview();
    const submit = await screen.findByRole('button', { name: 'Print' });
    await waitFor(() => expect(submit).toBeEnabled());
    fireEvent.click(submit);
    fireEvent.submit(submit.closest('form')!);
    await waitFor(() => expect(location.search).toBe(''));
    expect(batch).not.toHaveBeenCalled();
    expect(queue).toHaveBeenCalledTimes(1);
    expect(queue).toHaveBeenCalledWith(expect.objectContaining({
      prepared_print_id: handoff.id, plate_id: 3, library_file_id: 37, printer_id: 2, ams_mapping: [3],
    }));
  });

  it('holds a revision superseded during the review, without retrying a stale submission', async () => {
    server.use(http.post('/api/v1/queue/', () => HttpResponse.json({ detail: 'Superseded' }, { status: 409 })));
    const queue = vi.spyOn(api, 'addToQueue');
    openReview();
    const submit = await screen.findByRole('button', { name: 'Print' });
    await waitFor(() => expect(submit).toBeEnabled());
    fireEvent.click(submit);
    expect(await screen.findByText(/This print is no longer available/)).toBeVisible();
    expect(submit).toBeDisabled();
    fireEvent.submit(submit.closest('form')!);
    expect(queue).toHaveBeenCalledTimes(1);
  });

  it.each(['plate', 'file', 'sliced content', 'printer'])('blocks direct submit if the %s changed', async changed => {
    if (changed === 'printer') server.use(http.get('/api/v1/printers/', () => HttpResponse.json([])));
    if (changed === 'plate') server.use(http.get('/api/v1/library/files/37/plates', () =>
      HttpResponse.json({ is_multi_plate: false, plates: [plates[0]] })));
    if (changed === 'file' || changed === 'sliced content') server.use(http.get('/api/v1/library/files/37', () =>
      HttpResponse.json({ ...file, ...(changed === 'file' ? { file_hash: 'b'.repeat(64) } : { file_type: '3mf' }) })));
    const queue = vi.spyOn(api, 'addToQueue');
    openReview();
    expect(await screen.findByText(/This print is no longer available/)).toBeVisible();
    const submit = screen.getByRole('button', { name: 'Print' });
    expect(submit).toBeDisabled();
    fireEvent.submit(submit.closest('form')!);
    expect(queue).not.toHaveBeenCalled();
  });

  it.each([404, 409])('shows an unavailable review if the handoff read returns %s', async status => {
    server.use(http.get('/api/v1/library/prepared-prints/:id', () => new HttpResponse(null, { status })));
    openReview();
    expect(await screen.findByRole('alert')).toHaveTextContent(/no longer available/);
    expect(screen.queryByRole('button', { name: 'Print' })).not.toBeInTheDocument();
  });

  it('requires permission before loading a private review', async () => {
    setAuthToken('test-token', 'session');
    server.use(
      http.get('*/api/v1/auth/status', () => HttpResponse.json({ auth_enabled: true, requires_setup: false })),
      http.get('*/api/v1/auth/me', () => HttpResponse.json({
        id: 7, username: 'reader', is_admin: false, permissions: ['library:read_own'],
      })),
    );
    const get = vi.spyOn(api, 'getPreparedPrint');
    openReview();
    expect(await screen.findByRole('alert')).toHaveTextContent(/do not have permission/);
    expect(get).not.toHaveBeenCalled();
  });

  it('retries a transient failure without submitting or dismissing', async () => {
    server.use(http.get('/api/v1/library/prepared-prints/:id',
      () => new HttpResponse(null, { status: 503 }), { once: true }));
    const queue = vi.spyOn(api, 'addToQueue');
    const dismiss = vi.spyOn(api, 'dismissPreparedPrint');
    openReview();
    fireEvent.click(await screen.findByRole('button', { name: 'Retry' }));
    expect(await screen.findByText(handoff.title)).toBeVisible();
    expect(queue).not.toHaveBeenCalled();
    expect(dismiss).not.toHaveBeenCalled();
  });

  it('rejects malformed links without looking up a different job', async () => {
    const get = vi.spyOn(api, 'getPreparedPrint');
    openReview('invalid');
    expect(await screen.findByRole('alert')).toHaveTextContent(/no longer available/);
    expect(get).not.toHaveBeenCalled();
  });
});
