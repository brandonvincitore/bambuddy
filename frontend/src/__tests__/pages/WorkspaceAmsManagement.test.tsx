import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Route, Routes } from 'react-router-dom';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { render } from '../utils';
import { server } from '../mocks/server';
import { Layout } from '../../components/Layout';
import { PrintersPage } from '../../pages/PrintersPage';

const pro = { id: 0, module_type: 'n3f', dry_time: 0, tray: [
  { id: 0, tray_type: 'PLA', tag_uid: '0123456789ABCDEF' },
  { id: 1, exists: true }, { id: 2, exists: false }, { id: 3, tray_type: 'PETG' },
] };
const ht = { id: 128, module_type: 'n3s', dry_time: 0, tray: [{ id: 0, tray_type: 'ABS' }] };

function mount(status = {}) {
  const plan = vi.fn();
  const command = vi.fn();
  const assigned = vi.fn();
  const inventory = vi.fn();
  const spool = { id: 17, brand: 'Acme', material: 'PLA', color_name: 'Lime', rgba: 'BBFF00FF', label_weight: 1000, weight_used: 100 };
  server.use(
    http.get('/api/v1/settings/', () => HttpResponse.json({ spoolman_enabled: false })),
    http.get('/api/v1/settings/spoolman', () => HttpResponse.json({ spoolman_enabled: 'false' })),
    http.get('/api/v1/printers/', () => HttpResponse.json([{ id: 1, name: 'Workshop', model: 'H2D', is_active: true }])),
    http.get('/api/v1/printers/:id/status', () => HttpResponse.json({
      state: 'IDLE', connected: true, temperatures: {}, supports_drying: true, ams: [pro, ht], vt_tray: [], ...status,
    })),
    http.get('/api/v1/printers/:id/inventory-remain', () => {
      inventory();
      return HttpResponse.json({ inventory_remain_g: {} });
    }),
    http.get('/api/v1/printer-sensor-history/:id', () => HttpResponse.json({ series: [] })),
    http.get('/api/v1/scheduled-dryings', () => HttpResponse.json([
      { id: 11, printer_id: 1, ams_id: 0, status: 'pending', start_after: null },
    ])),
    http.get('/api/v1/printers/:id/ams/:amsId/drying-plan', ({ params }) => {
      plan(params.amsId);
      return HttpResponse.json({ temp: 52, hours: 6, filament: 'PLA', trays: [], pull_out_slots: [], limiting_slots: [], longest_slots: [] });
    }),
    http.post('/api/v1/printers/:id/drying/:action', () => {
      command();
      return HttpResponse.json({});
    }),
    http.get('/api/v1/inventory/spools', () => HttpResponse.json([spool])),
    http.post('/api/v1/inventory/assignments', async ({ request }) => {
      assigned(await request.json());
      return HttpResponse.json({ id: 25, configured: true });
    }),
  );
  render(<Routes><Route element={<Layout />}><Route index element={<PrintersPage />} /></Route></Routes>);
  return { plan, command, assigned, inventory };
}

async function manage(name: string) {
  fireEvent.click(await screen.findByRole('button', { name }, { timeout: 3000 }));
  return within(await screen.findByRole('dialog', { name }));
}

describe('Workspace AMS management', () => {
  beforeEach(() => {
    HTMLDialogElement.prototype.showModal = function () { this.open = true; };
    HTMLDialogElement.prototype.close = function () { this.open = false; };
  });

  it('distinguishes unrecognized from empty, protects RFID, assigns the selected slot and refreshes inventory', async () => {
    const { assigned, inventory } = mount();
    const dialog = await manage('AMS 2 Pro');
    expect(dialog.getByText('Unidentified spool')).toBeVisible();
    expect(dialog.getByText('Empty slot')).toBeVisible();
    expect(dialog.queryByRole('button', { name: /Assign Spool · A1/ })).toBeNull();
    expect(await dialog.findByTestId('scheduled-drying-pending')).toBeVisible();
    fireEvent.click(await dialog.findByRole('button', { name: 'Assign Spool · A2' }));
    expect(screen.queryByRole('dialog', { name: 'AMS 2 Pro' })).toBeNull();
    expect(await screen.findByText(/AMS-A Slot 2/)).toBeVisible();
    fireEvent.click(await screen.findByText('Acme PLA'));
    inventory.mockClear();
    fireEvent.click(screen.getByRole('button', { name: 'Assign Spool' }));
    await waitFor(() => expect(assigned).toHaveBeenCalledWith(expect.objectContaining({
      printer_id: 1, ams_id: 0, tray_id: 1, spool_id: 17,
    })));
    await waitFor(() => expect(inventory).toHaveBeenCalled());
  });

  it('confirms removal of a manual assignment and refreshes the matching slot in place', async () => {
    const remove = vi.fn();
    server.use(
      http.get('/api/v1/inventory/assignments', () => HttpResponse.json(remove.mock.calls.length ? [] : [{
        id: 9, printer_id: 1, ams_id: 128, tray_id: 0, spool_id: 42, spool: { id: 42, material: 'ABS', color_name: 'Gold' },
      }])),
      http.delete('/api/v1/inventory/assignments/1/128/0', () => {
        remove();
        return HttpResponse.json({ status: 'ok' });
      }),
    );
    mount();
    const dialog = await manage('AMS HT');
    fireEvent.click(await dialog.findByRole('button', { name: 'Unassign · HT-A' }));
    expect(remove).not.toHaveBeenCalled();
    fireEvent.click(dialog.getByRole('button', { name: 'Confirm' }));
    expect(await dialog.findByRole('button', { name: 'Assign Spool · HT-A' })).toBeVisible();
    expect(remove).toHaveBeenCalledTimes(1);
  });

  it('opens only the selected dryer and waits for a separate confirmation to heat', async () => {
    const { plan, command } = mount();
    const dialog = await manage('AMS HT');
    expect(await dialog.findByRole('button', { name: 'Assign Spool · HT-A' })).toBeVisible();
    expect(dialog.queryByTestId('scheduled-drying-pending')).toBeNull();
    fireEvent.click(dialog.getByRole('button', { name: 'Start Drying' }));
    expect(await screen.findByTestId('drying-start-confirm')).toBeVisible();
    await waitFor(() => expect(plan).toHaveBeenCalledWith('128'));
    expect(screen.queryByRole('dialog', { name: 'AMS HT' })).toBeNull();
    expect(command).not.toHaveBeenCalled();
  });

  it('opens a running cycle for review without stopping it', async () => {
    const { command } = mount({ ams: [{ ...ht, dry_time: 45, dry_status: 2 }] });
    const dialog = await manage('AMS HT');
    fireEvent.click(dialog.getByRole('button', { name: 'Drying status' }));
    fireEvent.click(await screen.findByTestId('drying-status-stop'));
    expect(screen.getByTestId('drying-status-stop')).toHaveTextContent('Confirm stop');
    expect(command).not.toHaveBeenCalled();
  });

  it('does not fall back to local inventory when Spoolman is down and explains screen-only operation', async () => {
    server.use(http.get('/api/v1/spoolman/status', () => HttpResponse.json({ enabled: true, connected: false })));
    mount({ drying_screen_only: true });
    const dialog = await manage('AMS 2 Pro');
    expect(await dialog.findByTestId('scheduled-drying-pending')).toBeVisible();
    expect(dialog.getByRole('button', { name: 'Start Drying' })).toBeDisabled();
    expect(dialog.getByText(/printer's own screen/)).toBeVisible();
    expect(dialog.getByText(/Spoolman is not reachable/)).toBeVisible();
    expect(dialog.queryByRole('button', { name: /Assign Spool/ })).toBeNull();
  });
});
