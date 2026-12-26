import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { Link, Outlet, Route, Routes } from 'react-router-dom';
import { http, HttpResponse } from 'msw';
import { render } from '../utils';
import { server } from '../mocks/server';
import { setAuthToken } from '../../api/client';
import { QueuePage } from '../../pages/QueuePage';

const pending = {
  id: 1, position: 1, status: 'pending', archive_id: 1, archive_name: 'Vase',
  printer_id: 1, printer_name: 'Studio', label: 'gift',
  created_at: '2026-01-19T00:00:00Z', print_time_seconds: 3600, filament_used_grams: 50,
};
const done = { ...pending, id: 2, status: 'completed', archive_name: 'Tray', completed_at: '2026-01-20T14:00:00Z' };

function renderQueue(visible = ['files', 'archives', 'queue']) {
  return render(
    <Routes>
      <Route element={<Outlet context={{ active: true, visible }} />}>
        <Route path="/queue" element={<>
          <Link to="/queue?tab=queue">Upcoming prints</Link>
          <QueuePage />
        </>} />
      </Route>
    </Routes>,
  );
}

beforeEach(() => {
  window.history.replaceState({}, '', '/queue');
  vi.mocked(localStorage.getItem).mockReturnValue(null);
  server.use(
    http.get('*/api/v1/queue/', () => HttpResponse.json([pending])),
    http.get('*/api/v1/queue/history', ({ request }) => {
      const status = new URL(request.url).searchParams.get('status');
      const items = !status || status === 'completed' ? [done] : [];
      return HttpResponse.json({ items, total: items.length, locations: [] });
    }),
    http.get('*/api/v1/queue/todo', () => HttpResponse.json({ count: 0, groups: [] })),
    http.get('*/api/v1/queue/batches', () => HttpResponse.json([])),
    http.get('*/api/v1/printers/', () => HttpResponse.json([{ id: 1, name: 'Studio', model: 'X1C' }])),
  );
});

afterEach(() => {
  setAuthToken(null);
  window.history.replaceState({}, '', '/');
});

describe('Personal print queue', () => {
  it('shows ways to start again when all jobs are in history, with no destructive shortcut', async () => {
    server.use(http.get('*/api/v1/queue/', () => HttpResponse.json([{ ...done, status: 'skipped' }])));
    renderQueue();
    expect(await screen.findByRole('heading', { name: 'No prints scheduled' })).toBeVisible();
    expect(screen.getByRole('link', { name: 'Browse Files' })).toHaveAttribute('href', '/files');
    expect(screen.getByRole('link', { name: 'Archives' })).toHaveAttribute('href', '/archives');
    expect(await screen.findByText('Tray')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Re-queue' })).toBeEnabled();
    expect(screen.queryByTitle('Remove')).toBeNull();
    expect(screen.queryByText('Total Queue Time')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'History' }));
    expect(await screen.findByTitle('Remove')).toBeInTheDocument();
  });

  it('keeps library destinations and scheduler updates within the user’s access', async () => {
    setAuthToken('test-token', 'session');
    server.use(
      http.get('*/api/v1/auth/status', () => HttpResponse.json({ auth_enabled: true, requires_setup: false })),
      http.get('*/api/v1/auth/me', () => HttpResponse.json({
        id: 7, username: 'member', is_admin: false, permissions: ['queue:read'],
      })),
      http.get('*/api/v1/queue/', () => HttpResponse.json([])),
    );
    renderQueue(['queue']);
    expect(await screen.findByText('No prints scheduled')).toBeVisible();
    expect(screen.queryByRole('link', { name: 'Browse Files' })).toBeNull();
    expect(screen.queryByRole('link', { name: 'Archives' })).toBeNull();
    await waitFor(() => expect(screen.getByTitle('You do not have permission to re-queue items')).toBeDisabled());
    fireEvent.click(screen.getByRole('button', { name: 'Queue Options' }));
    expect(screen.getByRole('button', { name: 'Shortest jobs first' })).toBeDisabled();
  });

  it('can recover from no matches and keeps the pending job controls available', async () => {
    renderQueue();
    expect(await screen.findByText('Vase')).toBeVisible();
    expect(screen.queryByRole('combobox')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Filters' }));
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'other' } });
    expect(screen.getByText('No matches found')).toBeVisible();
    expect(screen.queryByText('No prints scheduled')).toBeNull();
    expect(screen.queryByText('Tray')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Clear filters' }));
    expect(await screen.findByText('Vase')).toBeVisible();
    expect(screen.getByRole('searchbox')).toHaveValue('');
    fireEvent.click(screen.getByRole('button', { name: 'Queue Options' }));
    expect(screen.getByRole('combobox', { name: 'Sort' })).toHaveValue('position');
    fireEvent.click(screen.getByRole('button', { name: 'By Printer' }));
    expect(screen.getByRole('button', { name: 'By Printer' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByText('Vase')).toBeVisible();
  });

  it('keeps archived status filters out of the active queue, including same-page deep links', async () => {
    renderQueue();
    fireEvent.click(await screen.findByRole('button', { name: 'History 1' }));
    expect(await screen.findByText('Tray')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Filters' }));
    const status = screen.getByRole('combobox', { name: 'Status' });
    expect(within(status).queryByText('Pending')).toBeNull();
    fireEvent.change(status, { target: { value: 'failed' } });
    expect(await screen.findByText('No matches found')).toBeVisible();
    fireEvent.click(screen.getByRole('link', { name: 'Upcoming prints' }));
    expect(await screen.findByText('Vase')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Queue 1' })).toHaveAttribute('aria-pressed', 'true');
  });

  it('shows the correct empty History state even when upcoming jobs exist', async () => {
    window.history.replaceState({}, '', '/queue?tab=history');
    server.use(http.get('*/api/v1/queue/history', () => HttpResponse.json({ items: [], total: 0, locations: [] })));
    renderQueue();
    expect(await screen.findByText('No history yet')).toBeVisible();
    expect(screen.queryByText('No prints scheduled')).toBeNull();
    expect(screen.queryByText('Vase')).toBeNull();
  });

  it('includes only complete totals and keeps move and selection actions on the jobs', async () => {
    server.use(http.get('*/api/v1/queue/', () => HttpResponse.json([
      pending, { ...pending, id: 3, position: 2, archive_name: 'Planter', filament_used_grams: null },
    ])));
    renderQueue();
    expect(await screen.findByText('2h 0m')).toBeVisible();
    expect(screen.queryByTitle('Total Queue Weight')).toBeNull();
    expect(screen.getAllByRole('button', { name: 'Move Down' })[0]).toBeEnabled();
    fireEvent.click(screen.getByRole('button', { name: 'Select row Planter' }));
    expect(screen.getByText('1 selected')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Select row Planter' })).toHaveAttribute('aria-pressed', 'true');
  });

  it('keeps the secondary screens available in a compact phone menu', async () => {
    const matchMedia = window.matchMedia;
    const media = vi.spyOn(window, 'matchMedia').mockImplementation(query => ({
      ...matchMedia(query),
      matches: query === '(max-width: 767px)',
    }));
    try {
      renderQueue();
      const picker = await screen.findByRole('combobox', { name: 'Print Queue · More' });
      expect(within(picker).getByRole('option', { name: 'Batches' })).toBeInTheDocument();
      expect(within(picker).getByRole('option', { name: 'Pipelines' })).toBeInTheDocument();
      fireEvent.change(picker, { target: { value: 'timeline' } });
      expect(window.location.search).toContain('tab=timeline');
      expect(picker).toHaveValue('timeline');
      fireEvent.click(screen.getByRole('button', { name: /^Queue/ }));
      expect(await screen.findByText('Vase')).toBeVisible();
    } finally {
      media.mockRestore();
    }
  });

  it('shows what a staged job is waiting for and qualifies its completion estimate', async () => {
    server.use(http.get('*/api/v1/queue/', () => HttpResponse.json([{ ...pending, manual_start: true }])));
    renderQueue();
    expect(await screen.findByText('Staged')).toBeVisible();
    expect(screen.queryByText('Pending')).toBeNull();
    expect(await screen.findByRole('button', { name: 'Start Print' })).toBeEnabled();
    expect(await screen.findByText(/if started now/)).toBeVisible();
    expect(screen.queryByTitle('Total Queue Time')).toBeNull();
  });

  it('does not imply a printer is available when a filter hides the running job', async () => {
    server.use(http.get('*/api/v1/queue/', ({ request }) => {
      const statuses = new URL(request.url).searchParams.get('status')?.split(',');
      const jobs = [pending, { ...pending, id: 2, status: 'printing', archive_name: 'Running' }];
      return HttpResponse.json(jobs.filter(job => !statuses || statuses.includes(job.status)));
    }));
    renderQueue();
    expect(await screen.findByText('Running')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Filters' }));
    fireEvent.change(screen.getByRole('combobox', { name: 'Status' }), { target: { value: 'pending' } });
    await waitFor(() => expect(screen.queryByText('Running')).toBeNull());
    expect(await screen.findByText('Vase')).toBeVisible();
    expect(screen.queryByTestId('queue-item-eta')).toBeNull();
  });

  it('offers retry instead of reporting an empty queue when the server fails', async () => {
    server.use(http.get('*/api/v1/queue/', () => new HttpResponse(null, { status: 503 }), { once: true }));
    renderQueue();
    expect(await screen.findByRole('alert')).toHaveTextContent('Failed to load data');
    expect(screen.queryByText('No prints scheduled')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByText('Vase')).toBeVisible();
  });
});
