import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, within, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Outlet, Route, Routes } from 'react-router-dom';
import { http, HttpResponse } from 'msw';
import { setAuthToken, type MaintenanceStatus } from '../../api/client';
import { render } from '../utils';
import { server } from '../mocks/server';
import { MaintenancePage } from '../../pages/MaintenancePage';

function task(id: number, name: string, overrides: Partial<MaintenanceStatus> = {}): MaintenanceStatus {
  return {
    id, printer_id: 1, printer_name: 'Workshop H2D', printer_model: 'H2D',
    maintenance_type_id: id, maintenance_type_name: name, maintenance_type_icon: null,
    maintenance_type_wiki_url: null, enabled: true, interval_type: 'hours', interval_hours: 100,
    current_hours: 150, hours_since_maintenance: 71, hours_until_due: 29,
    days_since_maintenance: null, days_until_due: null, last_performed_at: '2026-11-14T11:30:00Z',
    is_due: false, is_warning: false, ...overrides,
  };
}

function overview(items: MaintenanceStatus[]) {
  return {
    printer_id: 1, printer_name: 'Workshop H2D', printer_model: 'H2D', total_print_hours: 151.7,
    due_count: items.filter(i => i.enabled && i.is_due).length,
    warning_count: items.filter(i => i.enabled && i.is_warning).length,
    maintenance_items: items,
  };
}

function setup(...printers: ReturnType<typeof overview>[]) {
  if (printers.length) {
    server.use(http.get('*/api/v1/maintenance/overview', () => HttpResponse.json(printers)));
  }
  render(
    <Routes>
      <Route element={<Outlet context={{ active: true }} />}>
        <Route index element={<MaintenancePage />} />
      </Route>
    </Routes>,
  );
}

const plate = task(1, 'Clean build plate', {
  interval_type: 'prints', interval_hours: 50, count_since_maintenance: 52, count_until_due: -2,
  is_due: true, hours_until_due: 0, maintenance_type_wiki_url: 'https://example.com/plate',
});
const fan = task(2, 'Check fans', { is_warning: true, hours_until_due: 5, hours_since_maintenance: 95 });
const disabled = task(3, 'Replace filter', { enabled: false, is_due: true });
const rods = task(4, 'Wipe rods');

beforeEach(() => {
  server.use(http.get('*/api/v1/maintenance/types', () => HttpResponse.json([])));
});
afterEach(() => {
  setAuthToken(null);
});

describe('Maintenance workspace', () => {
  it('shows due and upcoming tasks first, with disabled reminders tucked away', async () => {
    const user = userEvent.setup();
    setup(
      { ...overview([rods]), printer_id: 2, printer_name: 'Bedroom A1' },
      overview([disabled, rods, fan, plate]),
    );
    const h2d = await screen.findByRole('region', { name: 'Workshop H2D' });
    expect(screen.getAllByRole('region')[0]).toBe(h2d);
    const rows = within(h2d).getAllByRole('group');
    expect(rows[0]).toHaveTextContent('Clean build plate');
    expect(rows[0]).toHaveTextContent('Overdue by 2 prints');
    expect(rows[1]).toHaveTextContent('Due in 5h');
    expect(rows[2]).toHaveTextContent('29h left');
    expect(screen.queryByText('Replace filter', { selector: 'strong' })).toBeNull();
    await user.click(within(h2d).getByRole('button', { name: '+1 more' }));
    expect(within(h2d).getByText('Replace filter', { selector: 'strong' }).closest('summary')).toHaveTextContent('Disabled');
  });

  it('never puts an urgent reminder behind more, even with four urgent tasks', async () => {
    setup(overview([
      fan, plate, rods,
      task(5, 'Check chute', { interval_type: 'grams', count_until_due: 0.1, is_warning: true }),
      task(6, 'Dust vents', { interval_type: 'days', days_until_due: 0.4, is_warning: true }),
    ]));
    expect(await screen.findByText('Due in < 1 g')).toBeVisible();
    expect(screen.getByText('Due in < 1 day')).toBeVisible();
    expect(screen.getByText('Overdue by 2 prints')).toBeVisible();
    expect(screen.getByText('Due in 5h')).toBeVisible();
    expect(screen.queryByText('Wipe rods')).toBeNull();
  });

  it('re-enables the selected task without performing it', async () => {
    const user = userEvent.setup();
    const toggled = vi.fn();
    server.use(http.patch('*/api/v1/maintenance/items/:id', async ({ request, params }) => {
      toggled(params.id, await request.json());
      return HttpResponse.json({ ...disabled, enabled: true });
    }));
    setup(overview([disabled]));
    await user.click(await screen.findByText('Replace filter', { selector: 'strong' }));
    expect(screen.queryByRole('button', { name: 'Mark as Done' })).toBeNull();
    await user.click(screen.getByRole('switch', { name: 'Enabled Replace filter' }));
    await waitFor(() => expect(toggled).toHaveBeenCalledOnce());
    expect(toggled).toHaveBeenCalledWith('3', { enabled: true });
  });

  it('keeps the printer and task in the completion confirmation, and only writes a confirmed record', async () => {
    const user = userEvent.setup();
    const performed = vi.fn();
    server.use(http.post('*/api/v1/maintenance/items/:id/perform', async ({ request, params }) => {
      performed(params.id, await request.json());
      return HttpResponse.json(plate);
    }));
    setup(overview([fan, plate]));
    await user.click(await screen.findByText('Clean build plate', { selector: 'strong' }));
    const details = within(screen.getByText('Clean build plate', { selector: 'strong' }).closest('details')!);
    expect(details.getByText('50 prints')).toBeVisible();
    expect(details.getByText('Last performed')).toBeVisible();
    expect(details.getByRole('link', { name: 'View documentation' })).toHaveAttribute('href', 'https://example.com/plate');
    await user.click(details.getByRole('button', { name: 'Mark as Done' }));
    expect(await screen.findByRole('heading', { name: 'Reset "Clean build plate"?' })).toBeVisible();
    expect(screen.getByText(/on Workshop H2D/)).toBeVisible();
    expect(performed).not.toHaveBeenCalled();
    await user.type(screen.getByLabelText('Comment (optional)'), 'Cleaned');
    await user.click(screen.getByRole('button', { name: 'Reset' }));
    await waitFor(() => expect(performed).toHaveBeenCalledOnce());
    expect(performed).toHaveBeenCalledWith('1', { notes: 'Cleaned' });
  });

  it('distinguishes healthy reminders from disabled, unavailable and unconfigured ones', async () => {
    const user = userEvent.setup();
    setup(
      overview([rods]),
      { ...overview([disabled]), printer_id: 2, printer_name: 'Disabled' },
      { ...overview([task(5, 'Check chute', { interval_type: 'grams', count_until_due: null })]), printer_id: 3, printer_name: 'Unknown' },
      { ...overview([]), printer_id: 4, printer_name: 'No tasks' },
    );
    expect(await screen.findByText('Nothing due')).toBeVisible();
    expect(screen.getAllByText('No active maintenance tasks')).toHaveLength(2);
    expect(screen.getByText('Unavailable')).toBeVisible();
    expect(screen.queryByText('0 g left')).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Configure maintenance types and intervals' }));
    expect(await screen.findByText('Maintenance Types')).toBeVisible();
  });

  it('does not invent an overdue period for a new schedule or at the exact point of service', async () => {
    setup(overview([
      task(5, 'Calendar reminder', { interval_type: 'days', last_performed_at: null, days_until_due: -1, is_due: true }),
      task(6, 'Count reminder', { interval_type: 'prints', count_until_due: 0, is_due: true }),
      task(7, 'Check spool', { interval_type: 'grams', interval_hours: 4000, count_until_due: 1500 }),
    ]));
    expect(await screen.findAllByText('Due now')).toHaveLength(2);
    expect(screen.queryByText(/overdue by/i)).toBeNull();
    expect(screen.getByText('1.5 kg left')).toBeVisible();
  });

  it('offers retry instead of treating a failed load as an empty or healthy schedule', async () => {
    const user = userEvent.setup();
    server.use(http.get('*/api/v1/maintenance/overview', () => new HttpResponse(null, { status: 500 })));
    setup();
    expect(await screen.findByRole('alert')).toHaveTextContent('Error loading data');
    expect(screen.queryByText('No printers configured')).toBeNull();
    expect(screen.queryByText('Nothing due')).toBeNull();
    server.use(http.get('*/api/v1/maintenance/overview', () => HttpResponse.json([])));
    await user.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByText('No printers configured')).toBeVisible();
    expect(screen.queryByText('All maintenance up to date')).toBeNull();
  });

  it('keeps partial print hours and lets the operator cancel without writing changes', async () => {
    const user = userEvent.setup();
    const update = vi.fn();
    server.use(http.patch('*/api/v1/maintenance/printers/:id/hours', async ({ request, params }) => {
      update(params.id, new URL(request.url).search);
      return HttpResponse.json({ printer_id: 1, total_hours: 155.5 });
    }));
    setup(overview([fan]));
    await user.click(await screen.findByTitle('Edit Print Hours'));
    const field = screen.getByRole('spinbutton', { name: 'Total Print Time' });
    expect(field).toHaveValue(151.7);
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('spinbutton')).toBeNull();
    expect(update).not.toHaveBeenCalled();
    await user.click(screen.getByTitle('Edit Print Hours'));
    const edit = screen.getByRole('spinbutton');
    await user.clear(edit);
    await user.type(edit, '155.5');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(update).toHaveBeenCalledOnce());
    expect(update).toHaveBeenCalledWith('1', '?total_hours=155.5');
  });

  it('lets a phone user cancel an interval change without a keyboard or a write', async () => {
    const update = vi.fn();
    const user = userEvent.setup();
    server.use(http.patch('*/api/v1/maintenance/items/:id', () => {
      update();
      return HttpResponse.json(plate);
    }));
    setup(overview([plate]));
    await user.click(await screen.findByRole('button', { name: 'Settings' }));
    await user.click(await screen.findByRole('button', { name: '50 prints' }));
    await user.clear(screen.getByRole('spinbutton', { name: 'Interval' }));
    expect(screen.getByRole('button', { name: 'OK' })).toBeDisabled();
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.getByRole('button', { name: '50 prints' })).toBeEnabled();
    expect(update).not.toHaveBeenCalled();
  });

  it('names the custom task fields and announces the selected icon and printers', async () => {
    const user = userEvent.setup();
    setup(overview([plate]));
    await user.click(await screen.findByRole('button', { name: 'Settings' }));
    await user.click(await screen.findByRole('button', { name: 'Add Custom Type' }));
    await user.type(screen.getByRole('textbox', { name: 'Name' }), 'Wipe enclosure');
    const fanIcon = screen.getByRole('button', { name: 'Fan' });
    await user.click(fanIcon);
    expect(fanIcon).toHaveAttribute('aria-pressed', 'true');
    const printer = screen.getByRole('button', { name: 'Workshop H2D' });
    expect(printer).toHaveAttribute('aria-pressed', 'false');
    await user.click(printer);
    expect(printer).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('button', { name: 'Add Type' })).toBeEnabled();
  });

  it('disables commands for read-only access while leaving the log and details available', async () => {
    const user = userEvent.setup();
    setAuthToken('test-token-1', 'session');
    server.use(
      http.get('*/api/v1/auth/status', () => HttpResponse.json({ auth_enabled: true, requires_setup: false })),
      http.get('*/api/v1/auth/me', () => HttpResponse.json({
        id: 9, username: 'viewer', is_active: true, is_admin: false, groups: [],
        permissions: ['maintenance:read'], created_at: '2026-01-01T00:00:00Z',
      })),
    );
    setup(overview([fan]));
    await user.click(await screen.findByText('Check fans', { selector: 'strong' }));
    expect(await screen.findByTitle('You do not have permission to edit print hours')).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Log' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Mark as Done' })).toBeDisabled();
    expect(screen.getByRole('switch', { name: 'Enabled Check fans' })).toBeDisabled();
  });
});
