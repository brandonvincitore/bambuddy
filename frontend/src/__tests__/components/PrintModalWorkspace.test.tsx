import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useState, type ReactNode } from 'react';
import { QueryClientProvider } from '@tanstack/react-query';
import { Outlet, Route, Routes } from 'react-router-dom';
import { http, HttpResponse } from 'msw';
import userEvent from '@testing-library/user-event';
import { createTestQueryClient, fireEvent, render, screen, waitFor, within } from '../utils';
import { server } from '../mocks/server';
import { api, setAuthToken } from '../../api/client';
import { PrintModal } from '../../components/PrintModal';
import { FilamentMapping } from '../../components/PrintModal/FilamentMapping';

const requirement = {
  slot_id: 1, type: 'PLA', color: '#FF0000', tray_info_idx: 'GFA00', used_grams: 42, used_meters: 14,
};
const printer = { id: 1, name: 'Studio X1C', model: 'X1C', enabled: true, is_active: true };

function status(swapped = false) {
  return {
    ...printer, state: 'IDLE', connected: true, vt_tray: [],
    ams: [{ id: 0, tray: [
      { id: 0, tray_type: 'PLA', tray_color: swapped ? '0000FFFF' : 'FF0000FF', tray_info_idx: 'GFA00' },
      { id: 1, tray_type: 'PLA', tray_color: swapped ? 'FF0000FF' : '0000FFFF', tray_info_idx: 'GFA00' },
    ] }],
  };
}

function inventory(swapped = false) {
  const amounts = swapped ? [135, 12] : [640, 220];
  return {
    inventory_remain_g: { 0: amounts[0], 1: amounts[1] },
    slot_materials: status(swapped).ams[0].tray.map(({ id, tray_color }) => ({
      ams_id: 0, tray_id: id, global_tray_id: id, extruder: 0, remaining_g: amounts[id],
      material_key: 'preset:GFA00|color:' + tray_color.slice(0, 6),
    })),
  };
}

function ReopenPrint() {
  const [open, setOpen] = useState(false);
  return <>
    <button onClick={() => setOpen(true)}>Open job</button>
    {open && <PrintModal mode="create" archiveId={7} archiveName="Desk tray" onClose={() => setOpen(false)} />}
  </>;
}

function inWorkspace(element: ReactNode) {
  render(
    <Routes>
      <Route element={<Outlet context={{ active: true, visible: ['files'] }} />}>
        <Route path="*" element={element} />
      </Route>
    </Routes>,
  );
}

function openPrint(initialSelectedPrinterIds?: number[]) {
  inWorkspace(<PrintModal mode="create" archiveId={7} archiveName="Desk tray"
    initialSelectedPrinterIds={initialSelectedPrinterIds} onClose={vi.fn()} />);
}

function deferredRead() {
  let release!: () => void;
  const waiting = new Promise<void>(resolve => { release = resolve; });
  return { waiting, release };
}

beforeEach(() => {
  vi.mocked(localStorage.getItem).mockReturnValue(null);
  server.use(
    http.get('/api/v1/printers/', () => HttpResponse.json([printer])),
    http.get('/api/v1/printers/:id/status', () => HttpResponse.json(status())),
    http.get('/api/v1/printers/:id/inventory-remain', () => HttpResponse.json(inventory())),
    http.get('/api/v1/archives/:id', () => HttpResponse.json({ id: 7, sliced_for_model: 'X1C' })),
    http.get('/api/v1/archives/:id/plates', () => HttpResponse.json({ is_multi_plate: false, plates: [] })),
    http.get('/api/v1/archives/:id/filament-requirements', () => HttpResponse.json({ filaments: [requirement] })),
  );
});

afterEach(() => {
  vi.restoreAllMocks();
  setAuthToken(null);
});

describe('Workspace print dialog', () => {
  it('takes keyboard focus, cycles within setup and returns to the same file when dismissed', async () => {
    const user = userEvent.setup();
    inWorkspace(<ReopenPrint />);
    const trigger = screen.getByRole('button', { name: 'Open job' });
    await user.click(trigger);
    const dialog = await screen.findByRole('dialog');
    expect(dialog).toHaveFocus();
    await user.tab();
    const close = within(dialog).getByRole('button', { name: 'Close' });
    expect(close).toHaveFocus();
    await user.tab({ shift: true });
    expect(dialog.contains(document.activeElement)).toBe(true);
    expect(close).not.toHaveFocus();
    await user.tab();
    expect(close).toHaveFocus();
    await user.keyboard('{Escape}');
    expect(dialog).not.toBeInTheDocument();
    expect(trigger).toHaveFocus();
  });

  it.each(['file', 'plates', 'filaments'])('holds Print and direct submit while reading the library %s', async slow => {
    const client = createTestQueryClient();
    client.setDefaultOptions({ queries: { retry: false, staleTime: 60_000, gcTime: 60_000 } });
    // Another view saw the old file under the same ID a few seconds ago.
    client.setQueryData(['library-file-filaments', 7, 2], { filaments: [] });
    const add = vi.spyOn(api, 'addToQueue').mockRejectedValue(new Error('Unexpected queue submission'));
    const { waiting, release } = deferredRead();
    server.use(
      http.get('/api/v1/library/files/7', async () => {
        if (slow === 'file') await waiting;
        return HttpResponse.json({ id: 7, sliced_for_model: 'X1C' });
      }),
      http.get('/api/v1/library/files/7/plates', async () => {
        if (slow === 'plates') await waiting;
        return HttpResponse.json({ is_multi_plate: false, plates: [{ index: 2, name: 'Top' }] });
      }),
      http.get('/api/v1/library/files/7/filament-requirements', async ({ request }) => {
        const plate = new URL(request.url).searchParams.get('plate_id');
        if (slow === 'filaments' && plate === '2') await waiting;
        // The early whole-file query cannot substitute for the selected plate.
        return HttpResponse.json({ filaments: plate ? [requirement] : [] });
      }),
    );
    inWorkspace(<QueryClientProvider client={client}>
      <PrintModal mode="create" libraryFileId={7} archiveName="Desk tray" initialSelectedPrinterIds={[1]} onClose={vi.fn()} />
    </QueryClientProvider>);
    const submit = screen.getByRole('button', { name: 'Print' });
    try {
      await screen.findByText('Studio X1C');
      await waitFor(() => {
        expect(client.getQueriesData({ queryKey: ['print-mapping'] })[0]?.[1]).toBeDefined();
        if (slow === 'filaments') expect(client.getQueryState(['library-file-filaments', 7, 2])?.fetchStatus).toBe('fetching');
        expect(client.isFetching()).toBe(1);
      });
      expect(submit).toBeDisabled();
      expect(submit).toHaveAccessibleDescription(/Loading/i);
      fireEvent.submit(submit.closest('form')!);
      expect(add).not.toHaveBeenCalled();
    } finally {
      release();
    }
    expect(await screen.findByRole('combobox', { name: /Printer slot for PLA/ })).toHaveTextContent('A1');
    await waitFor(() => expect(submit).toBeEnabled());
  });

  it('retries an unreadable archive and accepts an explicitly empty filament list', async () => {
    const user = userEvent.setup();
    let reads = 0;
    server.use(http.get('/api/v1/archives/7/filament-requirements', () => {
      if (++reads === 1) return HttpResponse.json({ detail: 'Busy' }, { status: 503 });
      return HttpResponse.json({ filaments: [] });
    }));
    openPrint();
    const retry = await screen.findByRole('button', { name: 'Retry' });
    const submit = screen.getByRole('button', { name: 'Print' });
    expect(submit).toBeDisabled();
    await user.click(retry);
    await waitFor(() => expect(submit).toBeEnabled());
    expect(reads).toBe(2);
    expect(retry).not.toBeInTheDocument();
  });

  it('shows the real tray, remaining weight and total material for the chosen quantity', async () => {
    const user = userEvent.setup();
    openPrint();
    expect(screen.getByRole('dialog', { name: /Print.*Desk tray/i })).toBeVisible();
    const mapping = await screen.findByRole('button', { name: /Filament Mapping.*640g left/ });
    expect(mapping).toHaveAttribute('aria-expanded', 'false');
    expect(mapping).toHaveTextContent('42 g');
    expect(mapping).toHaveTextContent('A1');
    const quantity = screen.getByLabelText('Quantity');
    fireEvent.change(quantity, { target: { value: '2' } });
    fireEvent.blur(quantity);
    expect(mapping).toHaveTextContent('84 g');
    await user.click(mapping);
    await user.click(screen.getByRole('combobox', { name: /Printer slot for/ }));
    await user.click(within(await screen.findByRole('listbox')).getByText(/A2:/));
    await user.click(mapping);
    expect(mapping).toHaveTextContent('A2');
    expect(mapping).toHaveTextContent('220g left');
    expect(mapping).toHaveTextContent('Color mismatch');
  });

  it('reads one fresh pair on reopen, even with a warm cache, and holds submission until both arrive', async () => {
    const client = createTestQueryClient();
    client.setDefaultOptions({ queries: { retry: false, staleTime: 60_000, gcTime: 60_000 } });
    const read = vi.spyOn(api, 'getPrinterStatus');
    const grams = vi.spyOn(api, 'getInventoryRemain');
    const push = vi.spyOn(api, 'refreshPrinterStatus').mockResolvedValue({ status: 'ok' });
    const add = vi.spyOn(api, 'addToQueue').mockRejectedValue(new Error('Unexpected queue submission'));
    const user = userEvent.setup();
    inWorkspace(<QueryClientProvider client={client}><ReopenPrint /></QueryClientProvider>);
    await user.click(screen.getByRole('button', { name: 'Open job' }));
    const mapping = await screen.findByRole('button', { name: /Filament Mapping.*640g left/ });
    expect(mapping).toHaveTextContent('A1');
    expect(read).toHaveBeenCalledTimes(1);
    expect(grams).toHaveBeenCalledTimes(1);
    await user.keyboard('{Escape}');

    // Old values for all three legacy keys must not make Print available.
    client.setQueryData(['printer-status', 1], status());
    client.setQueryData(['printer-inventory-remain', 1], inventory());
    client.setQueryData(['printerStatus', 1], status());
    server.use(http.get('/api/v1/printers/:id/status', () => HttpResponse.json(status(true))));
    let release!: () => void;
    const deferred = new Promise<void>(resolve => { release = resolve; });
    grams.mockImplementationOnce(async () => { await deferred; return inventory(true); });
    await user.click(screen.getByRole('button', { name: 'Open job' }));
    await waitFor(() => expect(grams).toHaveBeenCalledTimes(2));
    const submit = screen.getByRole('button', { name: 'Print' });
    expect(submit).toBeDisabled();
    expect(screen.queryByText(/640g left/)).not.toBeInTheDocument();
    fireEvent.submit(submit.closest('form')!);
    expect(add).not.toHaveBeenCalled();
    release();
    expect(await screen.findByRole('button', { name: /Filament Mapping.*12g left/ })).toHaveTextContent('A2');
    expect(read).toHaveBeenCalledTimes(2);
    expect(push).not.toHaveBeenCalled();
    await user.click(submit);
    expect(await screen.findByText(/Not enough filament/i)).toBeVisible();
    expect(add).not.toHaveBeenCalled();
  });

  it('ignores live churn while reviewing and re-reads status and weights together on request', async () => {
    const client = createTestQueryClient();
    const user = userEvent.setup();
    const read = vi.spyOn(api, 'getPrinterStatus');
    const grams = vi.spyOn(api, 'getInventoryRemain');
    const push = vi.spyOn(api, 'refreshPrinterStatus').mockResolvedValue({ status: 'ok' });
    const add = vi.spyOn(api, 'addToQueue').mockRejectedValue(new Error('Unexpected queue submission'));
    inWorkspace(<QueryClientProvider client={client}><ReopenPrint /></QueryClientProvider>);
    await user.click(screen.getByRole('button', { name: 'Open job' }));
    const mapping = await screen.findByRole('button', { name: /Filament Mapping.*640g left/ });
    server.use(
      http.get('/api/v1/printers/:id/status', () => HttpResponse.json(status(true))),
      http.get('/api/v1/printers/:id/inventory-remain', () => HttpResponse.json(inventory(true))),
    );
    client.setQueryData(['printerStatus', 1], { ...status(true), state: 'PAUSE' });
    await client.invalidateQueries({ queryKey: ['printer-inventory-remain'] });
    expect(await screen.findByText('Paused')).toBeVisible();
    expect(mapping).toHaveTextContent('A1');
    expect(mapping).toHaveTextContent('640g left');
    expect(grams).toHaveBeenCalledTimes(1);
    await user.click(mapping);
    const submit = screen.getByRole('button', { name: 'Print' });
    fireEvent.click(screen.getByRole('button', { name: 'Re-read' }));
    fireEvent.submit(submit.closest('form')!);
    expect(add).not.toHaveBeenCalled();
    await waitFor(() => expect(submit).toBeDisabled());
    await user.click(mapping);
    await waitFor(() => expect(mapping).toHaveTextContent('12g left'), { timeout: 2500 });
    expect(mapping).toHaveTextContent('A2');
    expect(submit).toBeEnabled();
    expect(push).toHaveBeenCalledTimes(1);
    expect(read).toHaveBeenCalledTimes(2);
    expect(grams).toHaveBeenCalledTimes(2);
  });

  it('refreshes only the requested printer, and reads again after deselecting and selecting it', async () => {
    const second = { ...printer, id: 2, name: 'Workshop X1C' };
    const user = userEvent.setup();
    const grams = vi.spyOn(api, 'getInventoryRemain');
    const push = vi.spyOn(api, 'refreshPrinterStatus').mockResolvedValue({ status: 'ok' });
    server.use(
      http.get('/api/v1/printers/', () => HttpResponse.json([printer, second])),
      http.get('/api/v1/bulk/printer-statuses', () => HttpResponse.json([status(), { ...status(), ...second }])),
      http.get('/api/v1/printers/:id/status', ({ params }) => HttpResponse.json({ ...status(), id: Number(params.id) })),
    );
    openPrint();
    const firstButton = await screen.findByRole('button', { name: /Studio X1C/ });
    const secondButton = screen.getByRole('button', { name: /Workshop X1C/ });
    await user.click(firstButton);
    await screen.findByRole('button', { name: /Filament Mapping.*640g left/ });
    await user.click(secondButton);
    await waitFor(() => expect(screen.getByRole('button', { name: 'Print' })).toBeEnabled());
    await user.click(screen.getAllByRole('checkbox', { name: 'Custom mapping' })[1]);
    await user.click(screen.getByRole('button', { name: 'Re-read' }));
    expect(screen.getByRole('button', { name: 'Print' })).toBeDisabled();
    await waitFor(() => expect(screen.getByRole('button', { name: 'Print' })).toBeEnabled(), { timeout: 2500 });
    expect(push.mock.calls).toEqual([[2]]);
    expect(grams.mock.calls).toEqual([[1], [2], [2]]);
    await user.click(firstButton);
    server.use(
      http.get('/api/v1/printers/1/status', () => HttpResponse.json(status(true))),
      http.get('/api/v1/printers/1/inventory-remain', () => HttpResponse.json(inventory(true))),
    );
    await user.click(firstButton);
    await user.click(secondButton);
    expect(await screen.findByRole('button', { name: /Filament Mapping.*12g left/ })).toHaveTextContent('A2');
    expect(grams.mock.calls).toEqual([[1], [2], [2], [1]]);
  });

  it.each(['status', 'inventory'])('discards a pending %s read when the same printer is reselected', async slow => {
    const client = createTestQueryClient();
    const second = { ...printer, id: 2, name: 'Workshop X1C' };
    const user = userEvent.setup();
    const { waiting, release } = deferredRead();
    let statusReads = 0;
    let inventoryReads = 0;
    server.use(
      http.get('/api/v1/printers/', () => HttpResponse.json([printer, second])),
      http.get('/api/v1/bulk/printer-statuses', () => HttpResponse.json([status(), { ...status(), ...second }])),
      http.get('/api/v1/printers/1/status', async () => {
        const swapped = ++statusReads > 1;
        if (slow === 'status' && !swapped) await waiting;
        return HttpResponse.json(status(swapped));
      }),
      http.get('/api/v1/printers/1/inventory-remain', async () => {
        const swapped = ++inventoryReads > 1;
        if (slow === 'inventory' && !swapped) await waiting;
        return HttpResponse.json(inventory(swapped));
      }),
    );
    inWorkspace(<QueryClientProvider client={client}>
      <PrintModal mode="create" archiveId={7} archiveName="Desk tray" onClose={vi.fn()} />
    </QueryClientProvider>);
    const first = await screen.findByRole('button', { name: /Studio X1C/ });
    await waitFor(() => expect(client.getQueryData(['printerStatus', 1])).toBeDefined());
    try {
      await user.click(first);
      await waitFor(() => expect([statusReads, inventoryReads]).toEqual([1, 1]));
      expect(screen.getByRole('button', { name: 'Print' })).toBeDisabled();
      await user.click(first);
      await user.click(first);
      expect(await screen.findByRole('button', { name: /Filament Mapping.*12g left/ })).toHaveTextContent('A2');
    } finally {
      release();
    }
    await waitFor(() => expect(client.isFetching()).toBe(0));
    expect([statusReads, inventoryReads]).toEqual([2, 2]);
    expect(screen.getByRole('button', { name: /Filament Mapping.*12g left/ })).toHaveTextContent('A2');
  });

  it('discards the old pair if a refresh fails and allows a read-only retry', async () => {
    const push = vi.spyOn(api, 'refreshPrinterStatus').mockRejectedValue(new Error('Unavailable'));
    const user = userEvent.setup();
    openPrint();
    await user.click(await screen.findByRole('button', { name: /Filament Mapping.*640g left/ }));
    await user.click(screen.getByRole('button', { name: 'Re-read' }));
    const retry = await screen.findByRole('button', { name: /Retry/i });
    expect(screen.getByRole('button', { name: 'Print' })).toBeDisabled();
    expect(screen.queryByRole('button', { name: /Filament Mapping/ })).not.toBeInTheDocument();
    await user.click(retry);
    const mapping = await screen.findByRole('button', { name: /Filament Mapping/ });
    await user.click(mapping);
    expect(mapping).toHaveTextContent('640g left');
    expect(screen.getByRole('button', { name: 'Print' })).toBeEnabled();
    expect(push).toHaveBeenCalledTimes(1);
  });

  it('opens the exact unresolved picker by keyboard or tap and keeps intentional queueing available', async () => {
    const user = userEvent.setup();
    const add = vi.spyOn(api, 'addToQueue').mockRejectedValue(new Error('Unexpected queue submission'));
    server.use(http.get('/api/v1/archives/:id/filament-requirements', () => HttpResponse.json({
      filaments: [requirement, { ...requirement, slot_id: 2, type: 'PETG', tray_info_idx: 'GFG00' }],
    })));
    openPrint();
    const missing = await screen.findByRole('button', { name: /PETG.*Select slot/ });
    const mapping = screen.getByRole('button', { name: /Filament Mapping/ });
    expect(mapping).toHaveTextContent('Type not found');
    const submit = screen.getByRole('button', { name: 'Add to queue' });
    expect(submit).toBeEnabled();
    expect(submit).toHaveAccessibleDescription(/Filament type not loaded.*PETG/);
    expect(screen.queryByText(/as soon as an eligible printer is idle/)).not.toBeInTheDocument();
    missing.focus();
    await user.keyboard('{Enter}');
    const picker = screen.getByRole('combobox', { name: /Printer slot for PETG/ });
    expect(picker).toHaveFocus();
    expect(picker).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByRole('combobox', { name: /Printer slot for PLA/ })).toHaveAttribute('aria-expanded', 'false');
    const slots = screen.getByRole('listbox', { name: /PETG/ });
    expect(slots).toBeVisible();
    // A desktop display:contents wrapper has a zero-height rect. The
    // portaled options must still use the workspace contrast and row size.
    expect(slots).toHaveAttribute('data-ws-print-slots');
    await user.keyboard('{Escape}');
    expect(picker).toHaveFocus();
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
    await user.click(mapping);
    await user.click(screen.getByRole('button', { name: /PETG.*Select slot/ }));
    expect(screen.getByRole('listbox', { name: /PETG/ })).toBeVisible();
    expect(add).not.toHaveBeenCalled();
  });

  it('offers load and re-read when no tray is available, without opening an empty picker', async () => {
    const user = userEvent.setup();
    const push = vi.spyOn(api, 'refreshPrinterStatus').mockResolvedValue({ status: 'ok' });
    server.use(http.get('/api/v1/printers/:id/status', () => HttpResponse.json({ ...status(), ams: [] })));
    openPrint();
    await user.click(await screen.findByRole('button', { name: /PLA.*Load filament/ }));
    expect(screen.getByRole('button', { name: 'Re-read' })).toHaveFocus();
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
    expect(screen.getByRole('combobox', { name: /Printer slot for PLA/ })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Add to queue' })).toBeEnabled();
    expect(push).not.toHaveBeenCalled();
  });

  it('keeps the phone popup inside the scrollable fields and dismisses it when its anchor scrolls away', async () => {
    const user = userEvent.setup();
    openPrint();
    await user.click(await screen.findByRole('button', { name: /Filament Mapping.*640g left/ }));
    const trigger = screen.getByRole('combobox', { name: /Printer slot for PLA/ });
    const fields = trigger.closest('.ws-print-fields')!;
    const actions = screen.getByRole('button', { name: 'Print' });
    expect(fields).not.toContainElement(actions);
    expect(actions.closest('form')).toBe(trigger.closest('form'));
    // A short landscape viewport between the fixed heading and action strip.
    vi.spyOn(fields, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 60, 844, 240));
    const position = vi.spyOn(trigger, 'getBoundingClientRect').mockReturnValue(new DOMRect(120, 105, 400, 44));
    await user.click(trigger);
    const popup = screen.getByRole('listbox');
    expect(popup).toHaveAttribute('data-ws-print-slots');
    const top = parseFloat(popup.style.top);
    const maxHeight = parseFloat(popup.style.maxHeight);
    expect(top).toBeGreaterThanOrEqual(149);
    expect(maxHeight).toBeGreaterThanOrEqual(88);
    expect(top + maxHeight).toBeLessThanOrEqual(300);
    position.mockReturnValue(new DOMRect(120, 0, 400, 44));
    fireEvent.scroll(fields);
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
  });

  it('keeps a policy-blocked job visibly disabled in the action bar', async () => {
    setAuthToken('testing', 'session');
    server.use(
      http.get('*/api/v1/auth/status', () => HttpResponse.json({ auth_enabled: true, requires_setup: false })),
      http.get('/api/v1/auth/me', () => HttpResponse.json({
        id: 5, username: 'operator', is_active: true, is_admin: false, groups: [],
        permissions: ['printers:read', 'archives:read_all', 'queue:create'],
        filament_policies: [{ group: 'Operators', mode: 'block', rules: [{ match: 'filament_id', value: 'GFA00' }] }],
      })),
    );
    openPrint();
    expect(await screen.findByRole('button', { name: 'Blocked' })).toBeDisabled();
    expect(await screen.findByText(/your group can.t print with/i)).toBeVisible();
  });

  it('keeps the destination and expanded defaults for printing to a preselected printer', async () => {
    openPrint([1]);
    expect(await screen.findByText('Studio X1C')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Print Options' })).toHaveAttribute('aria-expanded', 'true');
    const flow = within(screen.getByRole('group', { name: 'Flow Calibration' }));
    fireEvent.click(flow.getByRole('button', { name: 'On' }));
    expect(flow.getByRole('button', { name: 'On' })).toHaveAttribute('aria-pressed', 'true');
    expect(flow.getByRole('button', { name: 'Off' })).toHaveAttribute('aria-pressed', 'false');
    expect(screen.getByLabelText(/Chamber target override/)).toBeVisible();
    expect(await screen.findByRole('button', { name: /Filament Mapping/ })).toHaveAttribute('aria-expanded', 'true');
  });

  it('keeps invalid drafts out of the queue and recovers with a relative start without submitting', async () => {
    const add = vi.spyOn(api, 'addToQueue').mockRejectedValue(new Error('Unexpected submission'));
    openPrint([1]);
    await waitFor(() => expect(screen.getByRole('button', { name: 'Print' })).toBeEnabled());
    fireEvent.click(screen.getByRole('button', { name: 'Schedule' }));
    const submit = screen.getByRole('button', { name: /Add to queue/i });
    const date = screen.getByRole('textbox', { name: 'Date' });
    const time = screen.getByRole('textbox', { name: 'Time' });
    const calendar = document.querySelector<HTMLInputElement>('input[type="datetime-local"]')!;
    expect(submit).toBeEnabled();
    fireEvent.change(time, { target: { value: '14:7' } });
    expect(time).toHaveAttribute('aria-invalid', 'true');
    expect(calendar.value).toBe('');
    expect(submit).toBeDisabled();
    fireEvent.submit(submit.closest('form')!);

    fireEvent.change(calendar, { target: { value: '2000-03-03T13:15' } });
    expect(date).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByText('Choose a time in the future.')).toBeVisible();
    expect(submit).toBeDisabled();
    fireEvent.submit(submit.closest('form')!);

    fireEvent.click(screen.getByRole('button', { name: 'in 3h' }));
    expect(Math.abs(new Date(calendar.value).getTime() - Date.now() - 3 * 3_600_000)).toBeLessThan(61_000);
    expect(submit).toBeEnabled();
    fireEvent.change(date, { target: { value: '' } });
    expect(submit).toBeDisabled();
    expect(calendar.value).toBe('');
    fireEvent.click(screen.getByRole('button', { name: 'Queue' }));
    expect(submit).toBeEnabled();
    expect(add).not.toHaveBeenCalled();
  });

  it('keeps scheduled start, manual hold and selected queue options explicit without submitting', async () => {
    const user = userEvent.setup();
    openPrint();
    await screen.findByText('Studio X1C');
    expect(screen.getByRole('button', { name: 'ASAP' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('button', { name: 'Print' })).toBeVisible();
    expect(screen.getByLabelText('Label')).not.toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Queue' }));
    expect(screen.getByRole('button', { name: /Add to queue/i })).toBeVisible();
    await user.click(screen.getByLabelText('Require manual start'));
    await user.click(screen.getByRole('button', { name: 'Schedule' }));
    expect(screen.getByLabelText('Require manual start')).toBeChecked();
    expect(screen.getByRole('textbox', { name: 'Date' })).toBeVisible();
    expect(screen.getByRole('textbox', { name: 'Time' })).toBeVisible();
    const options = screen.getByRole('button', { name: 'Queue Options' });
    await user.click(options);
    await user.type(screen.getByLabelText('Label'), 'Workshop');
    await user.click(screen.getByLabelText('Power off printer when done'));
    await user.click(options);
    expect(options).toHaveTextContent('Workshop');
    expect(options).toHaveTextContent('Auto power off after print');
    expect(screen.getByLabelText('Require manual start')).toBeChecked();
    await user.click(options);
    expect(screen.getByLabelText('Power off printer when done')).toBeChecked();
  });

  it('keeps review requirements visible and power controls disabled for a limited user', async () => {
    setAuthToken('testing', 'session');
    server.use(
      http.get('*/api/v1/auth/status', () => HttpResponse.json({ auth_enabled: true, requires_setup: false })),
      http.get('/api/v1/auth/me', () => HttpResponse.json({
        id: 5, username: 'operator', is_active: true, is_admin: false, groups: [],
        permissions: ['archives:read_all', 'queue:create'], created_at: '2026-03-10T08:00:00Z',
      })),
    );
    openPrint();
    expect(await screen.findByText(/Your print waits for review/)).toBeVisible();
    expect(screen.getByRole('button', { name: 'Add to queue' })).toBeVisible();
    expect(screen.queryByText(/start as soon as an eligible printer is idle/)).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Queue Options' }));
    expect(screen.getByLabelText('Power off printer when done')).toBeDisabled();
  });

  it('dismisses only the low-material warning and returns focus to the unsaved print', async () => {
    const add = vi.spyOn(api, 'addToQueue').mockRejectedValue(new Error('Unexpected queue submission'));
    server.use(http.get('/api/v1/printers/:id/inventory-remain', () => HttpResponse.json({
      inventory_remain_g: { 0: 12 },
      slot_materials: [{ ams_id: 0, tray_id: 0, global_tray_id: 0, material_key: 'preset:GFA00|color:FF0000', remaining_g: 12 }],
    })));
    const user = userEvent.setup();
    inWorkspace(<ReopenPrint />);
    await user.click(screen.getByRole('button', { name: 'Open job' }));
    await screen.findByRole('button', { name: /Filament Mapping.*12g left/ });
    const quantity = screen.getByLabelText('Quantity');
    fireEvent.change(quantity, { target: { value: '2' } });
    fireEvent.blur(quantity);
    const submit = screen.getByRole('button', { name: 'Print' });
    for (const dismiss of ['Escape', 'backdrop']) {
      await user.click(submit);
      const warning = await screen.findByRole('alertdialog', { name: /Not enough filament/i });
      expect(warning).toHaveFocus();
      expect(within(warning).getByRole('button', { name: /Print anyway/i })).toBeVisible();
      if (dismiss === 'Escape') await user.keyboard('{Escape}');
      else await user.click(warning);
      expect(warning).not.toBeInTheDocument();
      expect(submit).toHaveFocus();
      expect((quantity as HTMLInputElement).value).toBe('2');
      expect(add).not.toHaveBeenCalled();
    }
    await user.keyboard('{Escape}');
    expect(screen.getByRole('button', { name: 'Open job' })).toHaveFocus();
  });

  it('surfaces blocked filament and insufficient budget even when the mapping is collapsed', async () => {
    inWorkspace(<FilamentMapping printerId={1} blockedFilaments={['PLA']} filamentReqs={{ filaments: [requirement] }}
      manualMappings={{}} onManualMappingChange={vi.fn()} budgetAvailable={0.1} currencySymbol="$" defaultCostPerKg={25} />);
    const mapping = await screen.findByRole('button', { name: /Filament Mapping/ });
    expect(mapping).toHaveAttribute('aria-expanded', 'false');
    await waitFor(() => expect(screen.getAllByRole('alert')).toHaveLength(2));
    expect(screen.getByText(/Insufficient Budget/i)).toBeVisible();
    expect(screen.getByText(/your group can.t print with/i)).toBeVisible();
  });
});
