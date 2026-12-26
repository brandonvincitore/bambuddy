import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, within } from '../utils';
import { Outlet, Route, Routes, useSearchParams } from 'react-router-dom';
import { http, HttpResponse } from 'msw';
import { server } from '../mocks/server';
import { ArchivesPage } from '../../pages/ArchivesPage';
import { setAuthToken } from '../../api/client';

vi.mock('../../components/UploadModal', () => ({ UploadModal: () => <div role="dialog">3MF upload</div> }));
vi.mock('../../components/PrintModal', () => ({
  PrintModal: ({ archiveId, preselectPlateId }: { archiveId: number; preselectPlateId: number }) => (
    <div role="dialog">Print {archiveId} plate {preselectPlateId}</div>
  ),
}));
vi.mock('../../components/FinishedModelPreview', () => ({
  FinishedModelPreview: ({ id, source, plateId }: { id: number; source: string; plateId: number }) =>
    <div role="dialog">{source} {id} plate {plateId}</div>,
}));
vi.mock('../../components/ArchiveDetailModal', () => ({
  ArchiveDetailModal: function Detail({ archiveId }: { archiveId: number }) {
    const [params] = useSearchParams();
    return <div role="dialog">Archive {archiveId} run {params.get('run')}</div>;
  },
}));

const part = {
  id: 1, print_name: 'Desk tray', filename: 'Tray.gcode.3mf', file_path: 'Tray.gcode.3mf',
  file_size: 34500, status: 'completed', confirm_requested: true, user_verdict: null,
  print_time_seconds: 3700, printer_id: 1, plate_id: 2, filament_type: 'PLA', filament_color: '#DF6631',
  created_at: '2026-03-10T08:00:00Z', updated_at: '2026-03-10T08:00:00Z',
};
const parts = [part, { ...part, id: 2, print_name: 'Cable clip', status: 'failed', file_path: null }];

function openArchives(visible = ['archives', 'files']) {
  render(
    <Routes>
      <Route element={<Outlet context={{ active: true, visible }} />}>
        <Route path="/archives/:id?" element={<ArchivesPage />} />
      </Route>
    </Routes>,
  );
}

beforeEach(() => {
  window.history.replaceState({}, '', '/archives');
  vi.mocked(localStorage.getItem).mockReturnValue(null);
  server.use(
    http.get('/api/v1/archives/', () => HttpResponse.json(parts)),
    http.get('/api/v1/archives/stats', () => HttpResponse.json({})),
    http.get('/api/v1/archives/tags', () => HttpResponse.json([])),
    http.get('/api/v1/archives/no-3mf-warning', () => HttpResponse.json({ has_fallback: false })),
    http.get('/api/v1/archives/:id/plates', () => HttpResponse.json({ plates: [], is_multi_plate: false })),
    http.get('/api/v1/print-log/', () => HttpResponse.json({ items: [], total: 0 })),
    http.get('/api/v1/printers/', () => HttpResponse.json([{ id: 1, name: 'Studio X1C' }])),
    http.get('/api/v1/projects/', () => HttpResponse.json([])),
  );
});

afterEach(() => {
  setAuthToken(null);
  window.history.replaceState({}, '', '/');
});

describe('Personal workspace archives', () => {
  it.each(['grid', 'list'])('opens the saved plate from the %s thumbnail without opening details', async view => {
    vi.mocked(localStorage.getItem).mockImplementation(key => key === 'archiveViewMode' ? view : null);
    openArchives();
    const preview = await screen.findByRole('button', { name: '3D Preview Desk tray' });
    expect(screen.queryByRole('button', { name: '3D Preview Cable clip' })).toBeNull();
    expect(screen.queryByRole('dialog')).toBeNull();
    fireEvent.click(preview);
    expect(screen.getByRole('dialog')).toHaveTextContent('archive 1 plate 2');
    expect(window.location.pathname).toBe('/archives');
  });

  it('opens the carousel plate over the printed plate when the user changes the picture', async () => {
    server.use(
      http.get('/api/v1/archives/', () => HttpResponse.json([{ ...part, thumbnail_path: 'm.png' }])),
      http.get('/api/v1/archives/:id/plates', () => HttpResponse.json({
        plates: [{ index: 2, name: 'Base' }, { index: 5, name: 'Lid' }], is_multi_plate: true,
      })),
    );
    openArchives();
    const thumbnail = await screen.findByRole('button', { name: '3D Preview Desk tray' });
    fireEvent.mouseEnter(thumbnail);
    fireEvent.click(await screen.findByTitle('Lid'));
    expect(within(thumbnail).getByRole('img').getAttribute('src')).toContain('/plate-thumbnail/5');
    fireEvent.click(thumbnail);
    expect(screen.getByRole('dialog')).toHaveTextContent('archive 1 plate 5');
  });

  it('keeps bulk selection in charge of the thumbnail while selecting', async () => {
    openArchives();
    await screen.findByRole('button', { name: '3D Preview Desk tray' });
    fireEvent.click(screen.getByRole('button', { name: 'Select' }));
    expect(screen.queryByRole('button', { name: '3D Preview Desk tray' })).toBeNull();
  });

  it('keeps filters out of the initial tab order and offers outstanding reviews for completed prints', async () => {
    openArchives();
    await screen.findByText(/^Desk tray/);
    const filters = screen.getByRole('button', { name: 'Filters' });
    expect(filters).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByRole('combobox', { name: 'All Printers' })).not.toBeInTheDocument();
    const review = screen.getByRole('button', { name: 'Unconfirmed (1)' });
    fireEvent.click(review);
    expect(review).toHaveAttribute('aria-pressed', 'true');
    expect(screen.queryByText(/^Cable clip/)).not.toBeInTheDocument();
    fireEvent.click(review);
    expect(screen.getByText(/^Cable clip/)).toBeVisible();
    fireEvent.click(filters);
    const printers = screen.getByRole('combobox', { name: 'All Printers' });
    expect(printers).toBeVisible();
    fireEvent.keyDown(printers, { key: 'Escape' });
    expect(filters).toHaveFocus();
    expect(filters).toHaveAttribute('aria-expanded', 'false');
  });

  it('recovers from a saved collection and color that hide all prints without resetting the layout', async () => {
    const saved: Record<string, string> = {
      archiveViewMode: 'list', archiveCollection: 'failed', archiveFilterColors: '["#001122"]',
    };
    vi.mocked(localStorage.getItem).mockImplementation(key => saved[key] ?? null);
    openArchives();
    expect(await screen.findByText('No archives found')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Filters 2' })).toBeVisible();
    expect(screen.queryByText('No archives yet')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Clear filters' }));
    expect(await screen.findByRole('link', { name: /^Desk tray/ })).toHaveAttribute('href', '/archives/1');
    expect(screen.getByText(/^Cable clip/)).toBeVisible();
    expect(screen.getByTitle('List view')).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('textbox')).toHaveFocus();
  });

  it('shows a single print duration and uses the combined weight for repeated runs in the list', async () => {
    server.use(http.get('/api/v1/archives/', () => HttpResponse.json([
      { ...part, filament_used_grams: 50, run_count: 1 },
      { ...part, id: 2, print_name: 'Clip', filament_used_grams: 20, run_count: 3, total_filament_actual_grams: 64 },
    ])));
    openArchives();
    fireEvent.click(screen.getByTitle('List view'));
    expect(await screen.findByText('50.0 g')).toBeVisible();
    expect(screen.getByTitle('Print Time')).toBeVisible();
    expect(screen.getByText('3 prints')).toBeVisible();
    expect(screen.getByTitle('Total of 3 prints')).toHaveTextContent('64.0 g');
    expect(screen.queryByText('20.0 g')).not.toBeInTheDocument();
  });

  it('lets a new user upload a print and keeps the independent log available', async () => {
    server.use(http.get('/api/v1/archives/', () => HttpResponse.json([])));
    openArchives(['archives']);
    expect(await screen.findByText('No archives yet')).toBeVisible();
    expect(screen.queryByRole('link', { name: 'File Manager' })).not.toBeInTheDocument();
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
    expect(screen.getByTitle('Print Log')).toBeEnabled();
    fireEvent.click(screen.getByRole('button', { name: 'Upload 3MF' }));
    expect(screen.getByRole('dialog')).toHaveTextContent('3MF upload');
  });

  it('keeps upload shortcuts out of a read-only workspace and links to visible files', async () => {
    setAuthToken('read-only-token', 'session');
    server.use(
      http.get('/api/v1/archives/', () => HttpResponse.json([])),
      http.get('*/api/v1/auth/status', () => HttpResponse.json({ auth_enabled: true, requires_setup: false })),
      http.get('/api/v1/auth/me', () => HttpResponse.json({
        id: 7, username: 'archive-viewer', is_active: true, is_admin: false,
        groups: [], permissions: ['archives:read_all'], created_at: '2026-03-10T08:00:00Z',
      })),
    );
    openArchives();
    expect(await screen.findByRole('link', { name: 'File Manager' })).toHaveAttribute('href', '/files');
    expect(screen.queryByRole('button', { name: 'Upload 3MF' })).not.toBeInTheDocument();
    fireEvent.keyDown(document.body, { key: 'u' });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('offers a retry when the initial request fails instead of suggesting there are no archives', async () => {
    server.use(http.get('/api/v1/archives/', () => new HttpResponse(null, { status: 500 }), { once: true }));
    openArchives();
    fireEvent.click(await screen.findByRole('button', { name: 'Retry' }));
    expect(await screen.findByText(/^Desk tray/)).toBeVisible();
  });

  it.each(['grid', 'list'])('starts a reprint with its saved plate in %s and guards missing files', async view => {
    vi.mocked(localStorage.getItem).mockImplementation(key => key === 'archiveViewMode' ? view : null);
    openArchives();
    const link = await screen.findByRole('link', { name: /^Desk tray/ });
    const row = (node: HTMLElement) => within(node.closest<HTMLElement>('[data-archive-id]')!);
    expect(row(screen.getByText(/^Cable clip/)).getByRole('button', { name: 'Print' })).toBeDisabled();
    fireEvent.click(row(link).getByRole('button', { name: 'Print' }));
    expect(screen.getByRole('dialog')).toHaveTextContent('Print 1 plate 2');
    expect(window.location.pathname).toBe('/archives');
  });

  it('selects from the list without opening details, then follows the print name after closing selection', async () => {
    openArchives();
    await screen.findByText(/^Desk tray/);
    fireEvent.click(screen.getByTitle('List view'));
    fireEvent.click(screen.getByRole('button', { name: 'Select' }));
    const item = screen.getByRole('button', { name: 'Select Desk tray' });
    fireEvent.click(item);
    expect(item).toHaveAttribute('aria-pressed', 'true');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    fireEvent.click(screen.getByRole('link', { name: /^Desk tray/ }));
    expect(await screen.findByRole('dialog')).toHaveTextContent('Archive 1');
  });

  it('keeps the requested run intact when a deep link opens over an empty result', async () => {
    window.history.replaceState({}, '', '/archives/2?run=7');
    server.use(http.get('/api/v1/archives/', () => HttpResponse.json([])));
    openArchives();
    await screen.findByText('No archives yet');
    expect(screen.getByRole('dialog')).toHaveTextContent('Archive 2 run 7');
  });
});
