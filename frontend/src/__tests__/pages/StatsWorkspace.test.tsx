import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { Outlet, Route, Routes } from 'react-router-dom';
import { http, HttpResponse } from 'msw';
import { render } from '../utils';
import { server } from '../mocks/server';
import { StatsPage } from '../../pages/StatsPage';
import { setAuthToken } from '../../api/client';

const totals = {
  total_prints: 2, successful_prints: 1, failed_prints: 0, cancelled_prints: 1,
  total_print_time_hours: 1.5, total_filament_grams: 102, total_cost: 2.55,
  prints_by_filament_type: { PLA: 2, PETG: 1 }, prints_by_printer: { '1': 2 },
  printer_names: { '1': 'Retired printer' }, average_time_accuracy: null, time_accuracy_by_printer: null,
  total_energy_kwh: 0, total_energy_cost: 0, total_wear_cost: 0,
};
const recent = {
  print_name: 'Desk tray', status: 'completed', created_at: '2026-01-02T18:30:00Z',
  printer_id: 1, actual_time_seconds: 5400, print_time_seconds: 6000,
  filament_type: 'PLA, PETG,PLA', filament_used_grams: 100, cost: 2.50, quantity: 1,
};
const previous = {
  ...recent, print_name: 'Clip', status: 'stopped', created_at: '2026-01-01T16:30:00Z',
  actual_time_seconds: 0, filament_type: 'PLA', filament_used_grams: 2, cost: 0.05,
};

function renderStats(visible = ['stats', 'files', 'archives']) {
  return render(
    <Routes>
      <Route element={<Outlet context={{ active: true, visible, preferenceKey: 'workspace:test' }} />}>
        <Route path="/stats" element={<StatsPage />} />
      </Route>
    </Routes>,
  );
}

beforeEach(() => {
  window.history.replaceState({}, '', '/stats');
  vi.mocked(localStorage.getItem).mockReturnValue(null);
  server.use(
    http.get('*/api/v1/printers/', () => HttpResponse.json([])),
    http.get('*/api/v1/archives/stats', () => HttpResponse.json(totals)),
    http.get('*/api/v1/archives/slim', () => HttpResponse.json([recent, previous])),
  );
});
afterEach(() => {
  setAuthToken(null);
  window.history.replaceState({}, '', '/');
});

describe('Personal Insights', () => {
  it('summarizes the print outcomes, then expands recorded data without turning cancelled runs into estimates', async () => {
    renderStats();
    const tray = (await screen.findByText('Desk tray')).closest('details')!;
    const summary = screen.getByRole('region', { name: 'Quick Stats' });
    expect(summary).toHaveTextContent('102g');
    expect(summary).toHaveTextContent('1h 30m');
    expect(summary).toHaveTextContent('1 Completed');
    expect(summary).toHaveTextContent('1 Cancelled');
    expect(summary).not.toHaveTextContent('Failed');
    expect(screen.queryByText('Energy Used')).toBeNull();
    expect(screen.getByRole('link', { name: 'Archives' })).toHaveAttribute('href', '/archives');
    fireEvent.click(within(tray).getByText('Desk tray'));
    expect(tray.open).toBe(true);
    expect(within(tray).getByText('Retired printer')).toBeVisible();
    expect(within(tray).getByText('1h 30m (est. 1h 40m)')).toBeVisible();
    expect(within(tray).getByText('$2.50')).toBeVisible();
    const stopped = screen.getByText('Clip').closest('details')!;
    fireEvent.click(within(stopped).getByText('Clip'));
    expect(stopped).toHaveTextContent('Stopped');
    expect(stopped).not.toHaveTextContent(/0m|est\./);
  });

  it('keeps the combined weight of a multi-material run together and counts every reprint once', async () => {
    server.use(
      http.get('*/api/v1/archives/slim', () => HttpResponse.json([recent, { ...previous, filament_type: 'PETG,PLA' }])),
    );
    renderStats();
    const panel = (await screen.findByRole('heading', { name: 'By Material' })).closest('section')!;
    expect(panel).toHaveTextContent('PETG + PLA102g');
    const prints = within(panel).getByRole('button', { name: 'Prints' });
    fireEvent.click(prints);
    expect(prints).toHaveAttribute('aria-pressed', 'true');
    expect(panel).toHaveTextContent('PETG + PLA2');
    expect(panel).not.toHaveTextContent('102g');
  });

  it('omits the full breakdown when the scoped log is a subset of the totals', async () => {
    server.use(http.get('*/api/v1/archives/slim', () => HttpResponse.json([recent])));
    renderStats(['stats']);
    expect(await screen.findByText('Desk tray')).toBeVisible();
    expect(screen.queryByRole('heading', { name: 'By Material' })).toBeNull();
    expect(screen.queryByRole('link', { name: 'Archives' })).toBeNull();
    expect(screen.getByRole('region', { name: 'Quick Stats' })).not.toHaveTextContent('1h 30m');
  });

  it('does not round a sub-minute print down to zero or count an unknown outcome as a failure', async () => {
    server.use(
      http.get('*/api/v1/archives/stats', () => HttpResponse.json({
        ...totals, total_prints: 1, successful_prints: 0, cancelled_prints: 0, total_print_time_hours: 0,
      })),
      http.get('*/api/v1/archives/slim', () => HttpResponse.json([{ ...recent, actual_time_seconds: 28, status: 'printing' }])),
    );
    renderStats();
    expect(await screen.findByText('Desk tray')).toBeVisible();
    const summary = screen.getByRole('region', { name: 'Quick Stats' });
    expect(summary).toHaveTextContent('28');
    expect(summary).toHaveTextContent('1 Other');
    expect(summary).not.toHaveTextContent('Failed');
  });

  it('offers a first step when there are no prints instead of suggesting a zero success rate', async () => {
    server.use(
      http.get('*/api/v1/archives/stats', () => HttpResponse.json({ ...totals, total_prints: 0 })),
      http.get('*/api/v1/archives/slim', () => HttpResponse.json([])),
    );
    renderStats();
    expect(await screen.findByRole('heading', { name: 'No prints yet' })).toBeVisible();
    expect(screen.getByRole('link', { name: 'Browse Files' })).toHaveAttribute('href', '/files');
    expect(screen.queryByText('0%')).toBeNull();
    expect(screen.queryByText('Total Prints')).toBeNull();
  });

  it('keeps per-run data out of a statistics-only account and respects denied cost updates', async () => {
    setAuthToken('test-token', 'session');
    server.use(
      http.get('*/api/v1/auth/status', () => HttpResponse.json({ auth_enabled: true, requires_setup: false })),
      http.get('*/api/v1/auth/me', () => HttpResponse.json({
        id: 4, username: 'reader', is_admin: false, permissions: ['stats:read'],
      })),
    );
    renderStats(['stats']);
    expect(await screen.findByText('Total Prints')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Actions' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Recalculate Costs' })).toBeDisabled());
    expect(screen.queryByText('Desk tray')).toBeNull();
    expect(screen.queryByText('By Material')).toBeNull();
    expect(screen.getByText('Export Stats · Last 90 Days')).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Reset Layout' })).toBeNull();
  });

  it('can dismiss the picker by keyboard and clear a filter with no matches', async () => {
    server.use(
      http.get('*/api/v1/archives/stats', ({ request }) => HttpResponse.json(
        new URL(request.url).searchParams.has('date_from') ? { ...totals, total_prints: 0 } : totals,
      )),
    );
    renderStats();
    expect(await screen.findByText('Desk tray')).toBeVisible();
    const trigger = screen.getByRole('button', { name: 'All Time' });
    fireEvent.click(trigger);
    fireEvent.keyDown(screen.getByRole('button', { name: 'Today' }), { key: 'Escape' });
    expect(trigger).toHaveFocus();
    expect(trigger).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(trigger);
    fireEvent.click(screen.getByRole('button', { name: 'Today' }));
    expect(await screen.findByText('No matches found')).toBeVisible();
    expect(screen.queryByText('No prints yet')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Clear filters' }));
    expect(await screen.findByText('Desk tray')).toBeVisible();
    expect(screen.getByRole('button', { name: 'All Time' })).toBeVisible();
  });

  it('keeps the existing hidden widgets and saves view selection separately', async () => {
    const layout = JSON.stringify({ order: ['records', 'quick-stats'], hidden: ['quick-stats'], sizes: { records: 2 } });
    vi.mocked(localStorage.getItem).mockImplementation(key => key === 'bambusy-dashboard-layout-v2' ? layout : null);
    renderStats();
    expect(await screen.findByText('Desk tray')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Dashboard' }));
    expect(await screen.findByRole('heading', { name: 'Records' })).toBeVisible();
    expect(screen.queryByRole('heading', { name: 'Quick Stats' })).toBeNull();
    expect(screen.getByRole('button', { name: '1 Hidden' })).toBeVisible();
    expect(localStorage.setItem).toHaveBeenCalledWith('workspace:test:insights', 'dashboard');
    fireEvent.click(screen.getByRole('button', { name: 'Hide widget · Records' }));
    fireEvent.click(screen.getByRole('button', { name: '2 Hidden' }));
    fireEvent.click(screen.getByRole('button', { name: 'Records' }));
    expect(screen.getByRole('heading', { name: 'Records' })).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Overview' }));
    expect(await screen.findByText('Desk tray')).toBeVisible();
    expect(screen.queryByRole('button', { name: '1 Hidden' })).toBeNull();
    expect(localStorage.setItem).toHaveBeenCalledWith('workspace:test:insights', 'overview');
  });

  it('restores the dashboard and shows consistent accuracy and deviation, with no rate for a cancelled-only period', async () => {
    vi.mocked(localStorage.getItem).mockImplementation(key => key === 'workspace:test:insights' ? 'dashboard' : null);
    server.use(
      http.get('*/api/v1/archives/stats', () => HttpResponse.json({
        ...totals, successful_prints: 0, cancelled_prints: 2, average_time_accuracy: null,
      })),
      http.get('*/api/v1/archives/slim', () => HttpResponse.json([])),
    );
    renderStats();
    expect(await screen.findByRole('heading', { name: 'Success Rate' })).toBeVisible();
    expect(screen.queryByText('0%')).toBeNull();
    expect(screen.getByRole('button', { name: 'Dashboard' })).toHaveAttribute('aria-pressed', 'true');
    server.use(
      http.get('*/api/v1/archives/stats', () => HttpResponse.json({ ...totals, average_time_accuracy: 98.5 })),
    );
    fireEvent.click(screen.getByRole('button', { name: 'All Time' }));
    fireEvent.click(screen.getByRole('button', { name: 'Last 7 Days' }));
    expect(await screen.findByText('98.5%')).toBeVisible();
    expect(screen.getByText('-1.5%')).toBeVisible();
  });

  it('recovers from a failed summary request without showing an empty first run', async () => {
    server.use(http.get('*/api/v1/archives/stats', () => new HttpResponse(null, { status: 500 }), { once: true }));
    renderStats();
    expect(await screen.findByRole('alert')).toHaveTextContent('Error loading data');
    expect(screen.queryByText('No prints yet')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByText('Desk tray')).toBeVisible();
  });
});
