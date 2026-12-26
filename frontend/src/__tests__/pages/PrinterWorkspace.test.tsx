import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Route, Routes } from 'react-router-dom';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { render } from '../utils';
import { server } from '../mocks/server';
import { Layout } from '../../components/Layout';
import InventoryPage from '../../pages/InventoryPage';
import { PrintersPage } from '../../pages/PrintersPage';
import * as clipboard from '../../utils/clipboard';

const storage = new Map<string, string>();
const handoff = {
  id: '1fc44a91-7511-40fa-b691-207b4f82e74d', printer_id: 1, file_id: 37, plate_id: 2,
  title: 'Cable winder', revision: 'Textured', warnings: ['Check the hinge'], seconds: 28980,
  grams: 216.61, filament: 'Blue PLA · A4', thread_id: '47efbacc-8cf2-4a1d-88af-c9c203ac8436',
  environment_id: 'ef7bc4dc-eb1b-47ab-aac6-ec6a0b1bd7b7',
};

function setup(count = 1, connected = true, status: Record<string, unknown> = {}, pending: Record<string, unknown>[] = []) {
  const printers = Array.from({ length: count }, (_, i) => ({
    id: i + 1, name: 'Studio ' + (i + 1), model: status.model ?? 'X1C', is_active: true, serial_number: 'TEST' + i,
  }));
  const pause = vi.fn();
  server.use(
    http.get('/api/v1/settings/spoolman', () => HttpResponse.json({ spoolman_enabled: 'false' })),
    http.get('/api/v1/printers/', () => HttpResponse.json(printers)),
    http.get('/api/v1/printers/:id/status', ({ params }) => HttpResponse.json({
      connected, state: 'RUNNING', current_print: 'Planter ' + params.id, progress: 64,
      layer_num: 192, total_layers: 300, remaining_time: 72, speed_level: 2,
      temperatures: { nozzle: 220, bed: 55 }, cooling_fan_speed: 80,
      ams: [{ id: 0, tray: [{ id: 0, tray_type: 'PLA', remain: 33 }, { id: 1, tray_type: 'PETG', remain: 52 }] }],
      tray_now: 0, vt_tray: [], hms_errors: [], ...status,
    })),
    http.get('/api/v1/printers/:id/inventory-remain', () => HttpResponse.json({ inventory_remain_g: { 0: 284 } })),
    http.get('/api/v1/ams-history/:printerId/:amsId', () => HttpResponse.json({ data: [] })),
    http.get('/api/v1/printer-sensor-history/:id', () => HttpResponse.json({ series: [] })),
    http.get('/api/v1/queue/', ({ request }) => HttpResponse.json(
      new URL(request.url).searchParams.get('status') === 'pending' ? pending : [],
    )),
    http.post('/api/v1/printers/:id/print/pause', ({ params }) => {
      pause(params.id);
      return HttpResponse.json({ success: true });
    }),
  );
  const view = render(
    <Routes>
      <Route element={<Layout />}>
        <Route index element={<PrintersPage />} />
        <Route path="inventory" element={<InventoryPage />} />
        <Route path="queue" element={<div />} />
        <Route path="files" element={<div />} />
        <Route path="projects/:id" element={<div />} />
      </Route>
    </Routes>,
  );
  return { ...view, pause };
}

function spoolCard(trigger: HTMLElement) {
  expect(trigger).toHaveAttribute('aria-expanded', 'true');
  const card = document.getElementById(trigger.getAttribute('aria-controls') ?? '');
  expect(card).toBeVisible();
  return card!;
}

describe('Modular workspace', () => {
  beforeEach(() => {
    storage.clear();
    vi.mocked(localStorage.getItem).mockImplementation(key => storage.get(key) ?? null);
    vi.mocked(localStorage.setItem).mockImplementation((key, value) => { storage.set(key, value); });
    HTMLDialogElement.prototype.showModal = function () { this.open = true; };
    HTMLDialogElement.prototype.close = function () { this.open = false; };
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    window.history.replaceState({}, '', '/');
    vi.mocked(localStorage.getItem).mockReset();
    vi.mocked(localStorage.setItem).mockReset();
  });

  it('opens a single printer directly and distinguishes inventory grams from printer percentages', async () => {
    setup();
    const filament = within(await screen.findByRole('region', { name: 'Filament' }, { timeout: 3000 }));
    const first = await filament.findByRole('button', { name: 'A1 PLA' });
    expect(await within(first).findByText('284 g')).toBeVisible();
    expect(first).toHaveAccessibleDescription('284 g left');
    const second = filament.getByRole('button', { name: 'A2 PETG' });
    expect(within(second).getByText('52%')).toBeVisible();
    expect(second).toHaveAccessibleDescription('52% left');
    expect(screen.queryByText('284 g left')).toBeNull();
    expect(screen.getByText('Layer 192 / 300')).toBeVisible();
    expect(screen.queryByRole('searchbox')).not.toBeInTheDocument();
  });

  it('groups live readings once per enclosure and lets the feeding spool be inspected', async () => {
    setup(1, true, { ams: [
      { id: 0, module_type: 'n3f', humidity: 18, temp: 26.2, tray: [
        { id: 0, tray_type: 'PLA', tray_sub_brands: 'PLA Basic', tray_color: 'E67426FF' },
        { id: 1, exists: false }, { id: 2, tray_type: 'ABS', remain: 13 }, { id: 3, exists: true },
      ] },
      { id: 128, humidity: 28, temp: 23.5, tray: [{ id: 0, tray_type: 'PETG', remain: 73 }] },
    ] });
    const pro = await screen.findByRole('group', { name: 'AMS 2 Pro' });
    const ht = screen.getByRole('group', { name: 'AMS HT' });
    expect(within(pro).getAllByRole('button', { name: /^A[1-4] / })).toHaveLength(4);
    expect(within(ht).getAllByRole('button', { name: /^HT-A / })).toHaveLength(1);
    expect(within(pro).getByText('26.2°C')).toBeVisible();
    expect(within(pro).getByText('18%')).toBeVisible();
    expect(within(ht).getByText('23.5°C')).toBeVisible();
    expect(within(ht).getByText('28%')).toBeVisible();
    expect(within(ht).getByRole('button', { name: 'HT-A PETG' })).toHaveTextContent('73%');
    expect(within(pro).getByRole('button', { name: 'A2 Empty' })).toBeVisible();
    expect(within(pro).getByRole('button', { name: 'A4 Unknown' })).toBeVisible();
    const current = within(pro).getByRole('button', { name: 'A1 PLA' });
    expect(screen.queryByText('#E67426')).toBeNull();
    fireEvent.click(current);
    const card = spoolCard(current);
    expect(card).toHaveTextContent('#E67426');
    expect(card).toHaveTextContent('PLA Basic');
    expect(card).toHaveTextContent('Orange');
    fireEvent.keyDown(current, { key: 'Escape' });
    expect(screen.queryByText('#E67426')).toBeNull();
    expect(current).toHaveFocus();
  });

  it('keeps an external spool separate, without inventing enclosure readings', async () => {
    setup(1, true, {
      ams: [{ id: 0, humidity: -1, temp: null, tray: [{ id: 0, tray_type: 'PLA' }] }],
      vt_tray: [{ id: 254, tray_type: 'TPU', remain: 41 }],
    });
    const ams = await screen.findByRole('group', { name: 'AMS' });
    const external = screen.getByRole('group', { name: 'External' });
    expect(ams).not.toHaveTextContent('-1%');
    expect(external).toHaveTextContent('TPU');
    expect(external).not.toHaveTextContent('°C');
    expect(within(external).getByText('41%')).toBeVisible();
  });

  it('shows an assigned non-RFID roll as not loaded and ignores stale assignments on empty slots', async () => {
    setup(1, true, { ams: [{ id: 0, module_type: 'n3f', humidity: 28, temp: 26, tray: [
      { id: 0, tray_type: 'PLA' }, { id: 1, exists: true }, { id: 2, exists: false },
    ] }] });
    server.use(http.get('/api/v1/printers/:id/inventory-remain', () => HttpResponse.json({
      inventory_remain_g: {}, slot_materials: [1, 2].map(id => ({ ams_id: 0, tray_id: id, global_tray_id: id,
        spool: { brand: 'Bambu Lab', color_name: 'Lunar Silver', material: 'PETG', subtype: 'Basic', rgba: 'C2C2C2FF' } })),
    })));
    const assigned = await screen.findByRole('button', { name: 'A2 PETG' });
    expect(assigned).toHaveTextContent('not loaded');
    expect(screen.getByRole('button', { name: 'A3 Empty' })).toBeVisible();
    expect(screen.getByRole('button', { name: /Humidity · 28% · Outside target/ })).toBeVisible();
    fireEvent.click(assigned);
    const card = spoolCard(assigned);
    expect(card).toHaveTextContent('PETG Basic');
    expect(card).toHaveTextContent('Lunar Silver');
    expect(card).toHaveTextContent('#C2C2C2');
  });

  it('switches the detail card in one tap and closes it when the same spool is tapped again', async () => {
    const user = userEvent.setup();
    setup(1, true, { ams: [
      { id: 0, temp: 27, humidity: 0, dry_time: 90, tray: [
        { id: 0, tray_type: 'PLA', tray_color: 'C2C2C2FF' },
        { id: 1, tray_type: 'PETG', tray_color: 'FF6600FF' },
      ] },
    ] });
    server.use(http.get('/api/v1/printers/:id/inventory-remain', () => HttpResponse.json({
      inventory_remain_g: {}, slot_materials: [{ ams_id: 0, tray_id: 0, global_tray_id: 0,
        remaining_g: 412, spool: { color_name: 'Lunar Silver', material: 'PLA', subtype: 'Silk' } }],
    })));
    const first = await screen.findByRole('button', { name: 'A1 PLA' });
    expect(await within(first).findByText('412 g')).toBeVisible();
    expect(screen.getByText('0%', { selector: '.ws-climate > button' })).toBeVisible();
    await user.click(first);
    const card = spoolCard(first);
    expect(card).toHaveTextContent('PLA Silk');
    expect(card).toHaveTextContent('Lunar Silver');
    const second = screen.getByRole('button', { name: 'A2 PETG' });
    await user.click(second);
    expect(first).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByText(/Lunar Silver/)).toBeNull();
    expect(spoolCard(second)).toHaveTextContent('#FF6600');
    await user.click(second);
    expect(second).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByText('#FF6600')).toBeNull();
    expect(first).toHaveAttribute('aria-current', 'true');
  });

  it('offers Close even on a non-feeding spool and returns keyboard focus to that spool on Escape', async () => {
    const user = userEvent.setup();
    setup();
    const second = await screen.findByRole('button', { name: 'A2 PETG' });
    await user.click(second);
    const card = spoolCard(second);
    await user.click(within(card).getByRole('button', { name: 'Close' }));
    expect(card).not.toBeInTheDocument();
    expect(second).toHaveAttribute('aria-expanded', 'false');
    second.focus();
    await user.keyboard('{Enter}');
    within(spoolCard(second)).getByRole('button', { name: 'Close' }).focus();
    await user.keyboard('{Escape}');
    expect(second).toHaveAttribute('aria-expanded', 'false');
    expect(second).toHaveFocus();
  });

  it('dismisses inspection on an outside press without stealing focus from another control', async () => {
    setup();
    const second = await screen.findByRole('button', { name: 'A2 PETG' });
    const installed = screen.getByRole('link', { name: 'Installed · Filament' });
    fireEvent.click(second);
    const card = spoolCard(second);
    installed.focus();
    fireEvent.pointerDown(installed, { pointerType: 'touch' });
    expect(card).not.toBeInTheDocument();
    expect(second).toHaveAttribute('aria-expanded', 'false');
    expect(installed).toHaveFocus();
  });

  it('identifies a destructive action by the current print and the selected machine', async () => {
    const user = userEvent.setup();
    setup();
    await user.click(await screen.findByRole('button', { name: 'Print actions' }));
    await user.click(screen.getByRole('button', { name: 'Stop' }));
    const confirm = await screen.findByRole('alertdialog', { name: 'Stop Print' });
    expect(confirm).toHaveAccessibleDescription(/Planter 1.*Studio 1/);
    expect(within(confirm).getByRole('button', { name: 'Stop Print' })).toHaveAttribute('data-variant', 'danger');
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });

  it('opens the printer linked by Queue before the default view and allows changing it afterwards', async () => {
    storage.set('defaultView', '/files');
    window.history.replaceState({}, '', '/#printer-card-2');
    setup(2);
    expect(await screen.findByText('Planter 2')).toBeVisible();
    const select = screen.getByRole('combobox', { name: 'Printers' });
    expect(select).toHaveValue('2');
    expect(storage.get('workspace:local:printer')).toBe('2');
    fireEvent.change(select, { target: { value: '1' } });
    expect(await screen.findByText('Planter 1')).toBeVisible();
    expect(storage.get('workspace:local:printer')).toBe('1');
  });

  it('honors the first Home click after opening a direct link with a different startup page', async () => {
    storage.set('defaultView', '/files');
    window.history.replaceState({}, '', '/queue');
    setup(2);
    fireEvent.click(await screen.findByRole('link', { name: 'Home' }));
    expect(await screen.findByText('Planter 1')).toBeVisible();
  });

  it('routes the confirmed pause to the selected printer only', async () => {
    const user = userEvent.setup();
    const { pause } = setup(3);
    await user.selectOptions(await screen.findByRole('combobox', { name: 'Printers' }), '2');
    expect(await screen.findByText('Planter 2')).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Pause' }));
    expect(pause).not.toHaveBeenCalled();
    await user.click(await screen.findByRole('button', { name: 'Pause Print' }));
    await waitFor(() => expect(pause).toHaveBeenCalledWith('2'));
    expect(pause).toHaveBeenCalledTimes(1);
  });

  it('switches themes and persists widget visibility independently of the fleet view', async () => {
    const user = userEvent.setup();
    const view = setup();
    await user.click(await screen.findByRole('button', { name: 'Customize' }));
    const dialog = within(screen.getByRole('dialog'));
    await user.selectOptions(dialog.getByRole('combobox', { name: 'Theme' }), 'light');
    expect(document.documentElement).not.toHaveClass('dark');
    await user.selectOptions(dialog.getByRole('combobox', { name: 'Theme' }), 'dark');
    expect(document.documentElement).toHaveClass('dark');
    await user.selectOptions(dialog.getByRole('combobox', { name: 'Temperatures & cooling' }), 'separate');
    await user.click(dialog.getByRole('button', { name: 'Hide Cooling' }));
    await user.click(dialog.getByRole('button', { name: 'Open fleet view' }));
    expect(await screen.findByRole('searchbox')).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Workspace' }));
    expect(await screen.findByText('Layer 192 / 300')).toBeVisible();
    expect(view.container.querySelector('.ws-cooling')).toBeNull();
    expect(view.container.querySelector('.ws-temperatures')).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Customize' }));
    await user.click(screen.getByRole('button', { name: 'Reset Layout' }));
    expect(view.container.querySelector('.ws-thermal .ws-compact-air')).toBeVisible();
  });

  it.each(['RUNNING', 'PAUSE'])('keeps one player through fullscreen and At a glance while %s', async state => {
    const { container, pause } = setup(1, true, { state });
    const enter = await screen.findByRole('button', { name: 'Fullscreen' });
    const video = container.querySelector('.ws-print canvas');
    expect(video).toBeVisible();
    expect(container.querySelector('.ws-camera')).toBeNull();
    enter.focus();
    fireEvent.click(enter);
    const viewer = await screen.findByRole('dialog', { name: 'Studio 1' });
    expect(viewer.querySelector('canvas')).toBe(video);
    expect(container.querySelectorAll('canvas')).toHaveLength(1);
    expect(within(viewer).getByRole('button', { name: 'Zoom in' })).toBeVisible();
    fireEvent.click(within(viewer).getByRole('button', { name: 'Exit fullscreen' }));
    expect(enter).toHaveFocus();
    expect(container.querySelector('.ws-print canvas')).toBe(video);
    fireEvent.click(screen.getByRole('button', { name: 'At a glance' }));
    const monitor = screen.getByRole('dialog');
    expect(monitor.querySelector('canvas')).toBe(video);
    fireEvent.click(within(monitor).getByRole('button', { name: 'Close' }));
    expect(container.querySelector('.ws-print canvas')).toBe(video);
    expect(pause).not.toHaveBeenCalled();
  });

  it('offers a plate-specific preview, review and revision without queueing or mixing printers', async () => {
    const queue = vi.fn();
    server.use(
      http.get('/api/v1/library/prepared-prints', () => HttpResponse.json([
        handoff, { ...handoff, id: '2', printer_id: 2, title: 'Other job', thread_id: null },
      ])),
      http.get('/api/v1/library/files/37/model-preview', () => HttpResponse.json({ plates: [] })),
      http.post('/api/v1/queue/', () => { queue(); return HttpResponse.json({}); }),
    );
    setup(2);
    const panel = within(await screen.findByRole('region', { name: 'Ready to print' }));
    expect(panel.getByText('Cable winder')).toBeVisible();
    expect(panel.getByText('Plate 2 · Textured')).toBeVisible();
    expect(panel.getByText('Blue PLA · A4')).toBeVisible();
    expect(panel.getByText('8h 3m')).toBeVisible();
    expect(panel.getByText('217 g')).toBeVisible();
    expect(panel.getByText('Check the hinge')).toBeVisible();
    expect(panel.queryByText('Other job')).toBeNull();
    expect(panel.getByRole('link', { name: 'Review & Print' })).toHaveAttribute('href', '/files?prepared=' + handoff.id);
    const changes = new URL(panel.getByRole('link', { name: 'Make changes' }).getAttribute('href')!);
    expect(changes.pathname).toBe('/threads/' + handoff.environment_id + '/' + handoff.thread_id);
    expect(changes.searchParams.get('prompt')).toContain(handoff.id);
    const thumbnail = panel.getByRole('button', { name: 'Print preview · Cable winder' });
    expect(thumbnail.querySelector('img')?.src).toContain('/library/files/37/plate-thumbnail/2');
    fireEvent.click(thumbnail);
    const dialog = await screen.findByRole('dialog', { name: 'Cable winder' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Close' }));
    fireEvent.change(screen.getByRole('combobox', { name: 'Printers' }), { target: { value: '2' } });
    await screen.findByText('Other job');
    expect(screen.queryByText('Cable winder')).toBeNull();
    expect(screen.queryByRole('link', { name: 'Make changes' })).toBeNull();
    expect(queue).not.toHaveBeenCalled();
  });

  it('preserves an old workspace layout and can hide and reposition a prepared print', async () => {
    storage.set('workspace:local:desktop', JSON.stringify({
      order: ['print', 'camera', 'thermal', 'filament', 'temperatures', 'cooling', 'queue'],
      hidden: ['camera'], wide: ['filament'], collapsed: ['thermal'], thermalLayout: 'strip',
    }));
    server.use(http.get('/api/v1/library/prepared-prints', () => HttpResponse.json([handoff])));
    const { container } = setup();
    const card = await screen.findByRole('region', { name: 'Ready to print' });
    await waitFor(() => expect(container.querySelector('.ws-thermal')).toHaveClass('ws-collapsed'));
    expect(container.querySelector('.ws-camera')).toBeNull();
    fireEvent.click(within(card).getByRole('button', { name: 'Ready to print options' }));
    const dialog = within(screen.getByRole('dialog'));
    fireEvent.click(dialog.getByTitle('Move Up'));
    expect(container.querySelector('.ws-grid')?.firstElementChild).toBe(card);
    fireEvent.click(dialog.getByRole('button', { name: 'Hide Ready to print' }));
    expect(card).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Customize' }));
    fireEvent.click(screen.getByRole('button', { name: 'Show Ready to print' }));
    expect(screen.getByRole('region', { name: 'Ready to print' })).toBeVisible();
  });

  it('keeps the phone layout and the camera when a second print is prepared', async () => {
    const matchMedia = window.matchMedia;
    const media = vi.spyOn(window, 'matchMedia').mockImplementation(query => ({
      ...matchMedia(query), matches: query === '(max-width: 760px)',
    }));
    try {
      storage.set('workspace:local:mobile', JSON.stringify({
        order: ['print', 'camera', 'temperatures', 'filament', 'cooling', 'queue'],
        hidden: ['queue', 'filament'], wide: [], collapsed: [],
      }));
      server.use(http.get('/api/v1/library/prepared-prints', () => HttpResponse.json([handoff])));
      const { container } = setup();
      expect(await screen.findByRole('region', { name: 'Ready to print' })).toBeVisible();
      // Prepared selections and live status load independently. The camera
      // joins Current print only once the printer reports a running job.
      await waitFor(() => expect(container.querySelector('.ws-print canvas')).toBeVisible());
      expect(container.querySelector('.ws-queue')).toBeNull();
      expect(container.querySelector('.ws-filament')).toBeNull();
      expect(container.querySelector('.ws-temperatures')).toBeVisible();
    } finally {
      media.mockRestore();
    }
  });

  it('omits the optional panel on servers without handoffs', async () => {
    const list = vi.fn();
    server.use(http.get('/api/v1/library/prepared-prints', () => {
      list();
      return new HttpResponse(null, { status: 404 });
    }));
    setup();
    await screen.findByText('Planter 1');
    await waitFor(() => expect(list).toHaveBeenCalledOnce());
    expect(screen.queryByRole('region', { name: 'Ready to print' })).toBeNull();
  });

  it('only dismisses after confirmation, offers retry and removes the empty panel', async () => {
    const dismissed = vi.fn();
    server.use(
      http.get('/api/v1/library/prepared-prints', () => HttpResponse.json(dismissed.mock.calls.length < 2 ? [handoff] : [])),
      http.delete('/api/v1/library/prepared-prints/:id', ({ params }) => {
        dismissed(params.id);
        return new HttpResponse(null, { status: dismissed.mock.calls.length === 1 ? 503 : 204 });
      }),
    );
    setup(1, true, { state: 'IDLE', current_print: null });
    const remove = await screen.findByRole('button', { name: 'Dismiss “Cable winder”?' });
    fireEvent.click(remove);
    expect(screen.getByText(/file stays in your Library/)).toBeVisible();
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Cancel' }));
    expect(dismissed).not.toHaveBeenCalled();
    fireEvent.click(remove);
    const confirm = within(screen.getByRole('dialog')).getByRole('button', { name: 'Dismiss' });
    fireEvent.click(confirm);
    expect(await screen.findByText(/Could not dismiss/)).toBeVisible();
    fireEvent.click(confirm);
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Ready to print' })).toBeNull());
    expect(dismissed).toHaveBeenCalledTimes(2);
    expect(dismissed).toHaveBeenLastCalledWith(handoff.id);
  });

  it('keeps the camera separate while idle', async () => {
    const { container } = setup(1, true, { state: 'IDLE', current_print: null });
    const camera = await screen.findByRole('region', { name: 'Live camera' });
    expect(await within(camera).findByRole('button', { name: 'Fullscreen' })).toBeVisible();
    expect(container.querySelector('.ws-print .ws-stream')).toBeNull();
  });

  it('honours a hidden camera and enables a single player from Customize', async () => {
    storage.set('workspace:local:desktop', JSON.stringify({
      order: ['print', 'camera', 'filament', 'temperatures', 'cooling', 'queue'],
      hidden: ['camera'], wide: [], collapsed: [],
    }));
    const { container } = setup();
    await screen.findByText('Layer 192 / 300');
    expect(container.querySelector('.ws-stream')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Customize' }));
    const merge = screen.getByRole('checkbox', { name: 'Show camera in Current print' });
    expect(merge).not.toBeChecked();
    fireEvent.click(merge);
    expect(container.querySelector('.ws-print canvas')).toBeVisible();
    expect(container.querySelector('.ws-camera')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
    expect(container.querySelector('.ws-stream')).toBeNull();
  });

  it('restores a reordered, resized, collapsed layout on the next visit', async () => {
    const user = userEvent.setup();
    const first = setup();
    await user.click(await screen.findByRole('button', { name: 'Customize' }));
    await user.click(screen.getByRole('checkbox', { name: 'Show camera in Current print' }));
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Close' }));
    await user.click(await screen.findByRole('button', { name: 'Live camera options' }));
    const dialog = within(screen.getByRole('dialog'));
    await user.click(dialog.getByTitle('Move Up'));
    await user.click(dialog.getByRole('button', { name: 'Full width' }));
    await user.click(dialog.getByRole('button', { name: 'Collapse' }));
    first.unmount();
    const second = setup();
    const camera = await screen.findByRole('region', { name: 'Live camera' });
    expect(second.container.querySelector('.ws-grid')?.firstElementChild).toBe(camera);
    expect(camera).toHaveClass('ws-collapsed');
    await user.click(within(camera).getByRole('button', { name: 'Live camera' }));
    expect(camera).toHaveClass('ws-wide');
    expect(camera).not.toHaveClass('ws-collapsed');
  });

  it('keeps the Library selected on a direct project link and opens Files in the same shell', async () => {
    window.history.replaceState({}, '', '/projects/7');
    const user = userEvent.setup();
    const { container } = setup();
    const nav = await screen.findByRole('navigation', { name: 'Home' });
    expect(document.documentElement).toHaveClass('bg-graphite');
    expect(within(nav).getByRole('link', { name: 'Library' })).toHaveAttribute('aria-current', 'page');
    const section = within(container.querySelector('.ws-sections') as HTMLElement);
    expect(section.getByRole('link', { name: 'Projects' })).toHaveAttribute('aria-current', 'page');
    await user.click(section.getByRole('link', { name: 'File Manager' }));
    expect(window.location.pathname).toBe('/files');
    expect(section.getByRole('link', { name: 'File Manager' })).toHaveAttribute('aria-current', 'page');
    expect(within(nav).getByRole('link', { name: 'Home' })).not.toHaveAttribute('aria-current');
  });

  it('keeps a saved background and remembers the inventory view, with secondary actions behind a disclosure', async () => {
    storage.set('dark-background', 'cool');
    window.history.replaceState({}, '', '/inventory');
    const user = userEvent.setup();
    setup();
    const tools = await screen.findByRole('button', { name: 'Actions' });
    expect(document.documentElement).toHaveClass('bg-cool');
    expect(document.documentElement).not.toHaveClass('bg-graphite');
    expect(screen.getByRole('button', { name: 'Cards' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.queryByText('Import CSV')).toBeNull();
    await user.click(tools);
    expect(screen.getByText('Import CSV')).toBeVisible();
    await user.keyboard('{Escape}');
    expect(tools).toHaveFocus();
    expect(screen.queryByText('Import CSV')).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Table' }));
    expect(storage.get('workspace:local:inventory')).toBe('table');
  });

  it('honors a saved fleet selection even with only one printer', async () => {
    storage.set('workspace:local', 'false');
    setup();
    expect(await screen.findByRole('searchbox')).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Customize' })).toBeNull();
  });

  it('leaves larger installations in fleet view with a workspace option', async () => {
    setup(4);
    expect(await screen.findByRole('searchbox')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Workspace' })).toBeVisible();
  });

  it('does not show stale telemetry or command controls when disconnected', async () => {
    setup(1, false);
    expect(await screen.findByRole('button', { name: 'Manage printer' })).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Pause' })).toBeNull();
    expect(screen.queryByText('220°C')).toBeNull();
  });

  it('keeps Studio independent of the theme and can undo a reset without losing a hidden panel', async () => {
    storage.set('theme-mode', 'dark');
    const view = setup();
    await screen.findByText('Planter 1');
    const trigger = await screen.findByRole('button', { name: 'Customize' });
    expect(view.container.querySelector('.ws-shell')).toHaveAttribute('data-style', 'focus');
    expect(view.container.querySelector('.ws-layer-lines')).toBeNull();
    trigger.focus();
    fireEvent.click(trigger);
    const dialog = within(screen.getByRole('dialog'));
    fireEvent.click(dialog.getByRole('button', { name: 'Studio' }));
    expect(dialog.getByRole('button', { name: 'Studio' })).toHaveAttribute('aria-pressed', 'true');
    expect(document.documentElement).toHaveClass('dark');
    fireEvent.click(dialog.getByRole('button', { name: 'Hide Temperatures & cooling' }));
    fireEvent.click(dialog.getByRole('button', { name: 'Reset Layout' }));
    expect(view.container.querySelector('.ws-thermal')).toHaveAttribute('data-thermal', 'readouts');
    fireEvent.click(dialog.getByRole('button', { name: 'Undo' }));
    fireEvent.click(dialog.getByRole('button', { name: 'Close' }));
    expect(trigger).toHaveFocus();
    expect(view.container.querySelector('.ws-thermal')).toBeNull();
    expect(storage.get('workspace:local:style')).toBe('studio');
    view.unmount();
    const second = setup();
    await screen.findByText('Planter 1');
    expect(second.container.querySelector('.ws-shell')).toHaveAttribute('data-style', 'studio');
    expect(second.container.querySelector('.ws-layer-lines')).toBeTruthy();
    expect(second.container.querySelector('.ws-thermal')).toBeNull();
  });

  it('moves past hidden modules in the individual panel controls', async () => {
    storage.set('workspace:local:desktop', JSON.stringify({
      order: ['print', 'camera', 'filament', 'temperatures', 'cooling', 'queue'],
      hidden: ['temperatures', 'queue'], wide: [], collapsed: [],
    }));
    const { container } = setup();
    fireEvent.click(await screen.findByRole('button', { name: 'Cooling options' }));
    const dialog = within(screen.getByRole('dialog'));
    expect(dialog.getByTitle('Move Down')).toBeDisabled();
    fireEvent.click(dialog.getByTitle('Move Up'));
    const panels = [...container.querySelectorAll('.ws-panel')];
    expect(panels.indexOf(container.querySelector('.ws-cooling')!))
      .toBeLessThan(panels.indexOf(container.querySelector('.ws-filament')!));
    expect(dialog.getByTitle('Move Down')).toBeEnabled();
  });

  it('keeps the H2D on Readouts without the optional diagram assets', async () => {
    vi.stubEnv('VITE_BAMBUDDY_H2D_DIAGRAM', undefined);
    storage.set('workspace:local:style', 'studio');
    setup(1, true, { model: 'H2D', temperatures: { nozzle: 218, bed: 52 }, cooling_fan_speed: 70 });
    const panel = await screen.findByRole('region', { name: 'Temperatures & cooling' });
    expect(panel).toHaveAttribute('data-thermal', 'readouts');
    expect(panel.querySelector('.ws-thermal-art')).toBeNull();
  });

  it('locates H2D parts on hover and opens only the inspected history without disturbing Filament', async () => {
    vi.stubEnv('VITE_BAMBUDDY_H2D_DIAGRAM', '1');
    storage.set('workspace:local:style', 'studio');
    const requests: string[] = [];
    setup(1, true, { model: 'H2D', active_extruder: 0, cooling_fan_speed: 100, big_fan2_speed: 0,
      temperatures: { nozzle: 25, nozzle_2: 219.7, nozzle_2_target: 220, bed: 55, chamber: 37 } });
    server.use(http.get('/api/v1/printer-sensor-history/:id', ({ request }) => {
      requests.push(new URL(request.url).searchParams.get('hours')!);
      return HttpResponse.json({ series: [] });
    }));
    const panel = await screen.findByRole('region', { name: 'Temperatures & cooling' });
    const card = within(panel);
    expect(panel).toHaveAttribute('data-thermal', 'diagram');
    const neighbor = panel.previousElementSibling;
    expect(neighbor).toHaveClass('ws-filament');
    const image = () => panel.querySelector('.ws-thermal-art img');
    expect(image()).toHaveAttribute('data-view', 'front');
    const nozzle = card.getByRole('button', { name: /Right Nozzle.*220°C.*Target 220°C/ });
    expect(nozzle).toHaveAttribute('aria-current', 'true');
    expect(card.getByRole('button', { name: 'Inspect Right Nozzle' })).toBeVisible();
    fireEvent.pointerEnter(card.getByRole('button', { name: '100% Part Cooling Fan' }));
    expect(image()).toHaveAttribute('data-view', 'part');
    fireEvent.pointerEnter(card.getByRole('button', { name: '0% Exhaust' }));
    expect(image()).toHaveAttribute('data-view', 'back');
    fireEvent.pointerEnter(card.getByRole('button', { name: /Chamber.*37°C/ }));
    expect(panel.querySelector('.ws-thermal-art ellipse')).toBeTruthy();
    expect(requests).toEqual([]);
    fireEvent.click(nozzle);
    const detail = card.getByRole('dialog', { name: 'Right Nozzle' });
    expect(detail.querySelector('img')).toHaveAttribute('data-view', 'heads');
    expect(panel.previousElementSibling).toBe(neighbor);
    await waitFor(() => expect(requests).toEqual(['1']));
    fireEvent.click(within(detail).getByRole('button', { name: 'Next' }));
    expect(detail).toHaveAccessibleName('Bed');
    fireEvent.keyDown(detail, { key: 'Escape' });
    expect(card.queryByRole('dialog')).toBeNull();
    expect(nozzle).toHaveFocus();
  });

  it('opens Readouts on other printers and expands an inspected reading to full history', async () => {
    setup();
    const panel = await screen.findByRole('region', { name: 'Temperatures & cooling' });
    expect(panel).toHaveAttribute('data-thermal', 'readouts');
    fireEvent.click(within(panel).getByRole('button', { name: /Bed.*55°C/ }));
    const inspector = within(panel).getByRole('dialog', { name: 'Bed' });
    expect(panel.querySelector('img')).toBeNull();
    fireEvent.click(within(inspector).getByRole('button', { name: 'View heater history' }));
    const expanded = await screen.findByRole('dialog', { name: 'Heater History' });
    expect(within(expanded).getByRole('button', { name: 'Bed', pressed: true })).toBeVisible();
  });

  it('shows live values in the status strip and loads history only for an explicit inspection', async () => {
    storage.set('workspace:local:desktop', JSON.stringify({
      order: ['print', 'camera', 'thermal', 'filament', 'temperatures', 'cooling', 'queue'],
      hidden: [], wide: [], collapsed: [], thermalLayout: 'strip',
    }));
    const requests: string[] = [];
    setup(1, true, { temperatures: { nozzle: 219.8, nozzle_target: 225, bed: 54.9 }, cooling_fan_speed: 100 });
    server.use(http.get('/api/v1/printer-sensor-history/:id', ({ request }) => {
      requests.push(new URL(request.url).searchParams.get('hours')!);
      return HttpResponse.json({ series: [] });
    }));
    const strip = within(await screen.findByRole('region', { name: 'Temperatures & cooling' }));
    expect(strip.getByRole('button', { name: /Nozzle.*220°C.*Target 225°C/ })).toBeVisible();
    expect(strip.getByRole('button', { name: '100% Part Cooling Fan' })).toHaveTextContent('100%');
    expect(strip.queryByText('Auxiliary')).toBeNull();
    expect(requests).toEqual([]);
    fireEvent.click(strip.getByRole('button', { name: /Bed.*55°C/ }));
    const history = within(await screen.findByRole('dialog', { name: 'Heater History' }));
    expect(history.getByRole('button', { name: 'Bed', pressed: true })).toBeVisible();
    await waitFor(() => expect(requests).toEqual(['24']));
  });

  it('previews fan presets or an exact value without a command until Apply', async () => {
    const send = vi.fn();
    server.use(
      http.get('/api/v1/settings/ui-preferences', () => HttpResponse.json({ fan_speed_presets: '[0,35,85]' })),
      http.post('/api/v1/printers/:id/fan-speed', ({ request, params }) => {
        const query = new URL(request.url).searchParams;
        send(params.id, query.get('fan'), query.get('speed'));
        return HttpResponse.json({ success: true, message: 'Saved' });
      }),
    );
    setup();
    const trigger = await screen.findByRole('button', { name: /80% Part Cooling Fan/ });
    fireEvent.click(trigger);
    const first = within(screen.getByRole('dialog'));
    fireEvent.click(await first.findByRole('button', { name: '35 %' }));
    expect(first.getByRole('slider')).toHaveValue('35');
    expect(first.getByRole('spinbutton')).toHaveValue(35);
    fireEvent.click(first.getByRole('button', { name: 'Cancel' }));
    fireEvent.click(trigger);
    const next = within(screen.getByRole('dialog'));
    const apply = next.getByRole('button', { name: 'Apply' });
    expect(apply).toBeDisabled();
    fireEvent.change(next.getByRole('spinbutton'), { target: { value: '102' } });
    expect(apply).toBeDisabled();
    fireEvent.change(next.getByRole('spinbutton'), { target: { value: '63' } });
    expect(next.getByRole('slider')).toHaveValue('63');
    expect(send).not.toHaveBeenCalled();
    fireEvent.click(apply);
    await waitFor(() => expect(send).toHaveBeenCalledWith('1', 'part', '63'));
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('shows the active job in a read-only monitor and restores focus on exit', async () => {
    const { pause } = setup();
    const trigger = await screen.findByRole('button', { name: 'At a glance' });
    trigger.focus();
    fireEvent.click(trigger);
    const panel = within(await screen.findByRole('dialog', { name: 'Studio 1' }));
    expect(panel.getByText('Layer 192 / 300')).toBeVisible();
    expect(panel.getByText('1h 12m left')).toBeVisible();
    expect(panel.getByText('220°C')).toBeVisible();
    expect(panel.getByText('80%')).toBeVisible();
    expect(await panel.findByText('284 g left')).toBeVisible();
    expect(panel.getAllByRole('button')).toEqual([panel.getByRole('button', { name: 'Close' })]);
    fireEvent.click(panel.getByRole('button', { name: 'Close' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(trigger).toHaveFocus();
    expect(pause).not.toHaveBeenCalled();
  });

  it('shows the expected replacement slot instead of marking the empty one as feeding', async () => {
    setup(1, true, { state: 'PAUSE', expected_tray: 1, previous_tray: 0 });
    const prompt = await screen.findByText(/The printer is waiting for filament in this slot/);
    expect(prompt).toHaveTextContent(/Slot 2/);
    const expected = screen.getByRole('button', { name: /^A2 PETG The printer is waiting/ });
    expect(expected).toHaveAttribute('aria-pressed', 'true');
    expect(screen.queryByText('In use')).toBeNull();
    expect(screen.getByText('1h 12m left').parentElement?.childElementCount).toBe(1);
    expect(screen.getByRole('button', { name: 'Resume' })).toBeVisible();
  });

  it.each([
    [{ manual_start: true }, /manual start/i],
    [{ scheduled_time: '2099-08-01T12:00:00' }, /2099/],
    [{ waiting_reason: 'Waiting for filament: PETG' }, /Waiting for filament: PETG/],
  ] as const)('explains a lone held job without promising it will run next (%o)', async (fields, expected) => {
    setup(1, true, {}, [{ id: 41, position: 1, printer_id: 1, archive_name: 'Desk tray', status: 'pending', ...fields }]);
    const card = await screen.findByRole('link', { name: /Desk tray/ });
    expect(card).toHaveTextContent(expected);
    expect(card).toHaveAttribute('href', '/queue?tab=queue');
    expect(card.closest('section')).not.toHaveTextContent('Up next');
  });

  it('keeps a runnable job ahead of a staged job in the Home preview', async () => {
    setup(1, true, {}, [
      { id: 41, position: 1, printer_id: 1, archive_name: 'Desk tray', status: 'pending', manual_start: true },
      { id: 42, position: 2, printer_id: 1, archive_name: 'Bench hook', status: 'pending', filament_used_grams: 37 },
    ]);
    const card = await screen.findByRole('link', { name: /Bench hook/ });
    expect(card).toHaveTextContent('37 g');
    expect(card.closest('section')).toHaveTextContent('Up next');
    expect(screen.queryByText('Desk tray')).toBeNull();
  });

  it('replaces idle actions with the actual queue warmup, without offering a second start', async () => {
    setup(1, true, { state: 'IDLE', queue_preheat: {
      stage: 'preheat', queue_item_id: 72, job_name: 'Small tray', bed_target: 65, chamber_target: 0,
    } });
    expect(await screen.findByText('Small tray')).toBeVisible();
    expect(screen.getByText('Bed 55 / 65 °C')).toBeVisible();
    expect(screen.getByRole('progressbar', { name: 'Preheating' })).toBeVisible();
    expect(screen.queryByText('Ready to print')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Upload to print' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Start now' })).toBeNull();
  });

  it('links the last finished plate to that run, without reusing stale progress in standby', async () => {
    server.use(http.get('/api/v1/archives/last-per-printer', () => HttpResponse.json([{
      id: 17, run_id: 48, printer_id: 1, print_name: 'Cone', status: 'completed',
      actual_time_seconds: 4020, filament_used_grams: 42, filament_type: 'PLA',
    }])));
    setup(1, true, { state: 'IDLE' });
    expect(await screen.findByText('Ready to print')).toBeVisible();
    const last = await screen.findByRole('link', { name: /Cone/ });
    expect(last).toHaveAttribute('href', '/archives/17?run=48');
    expect(last).toHaveTextContent('1h 7m');
    expect(last).toHaveTextContent('42 g');
    expect(screen.queryByText('64%')).toBeNull();
    expect(screen.getByText('Loaded')).toBeVisible();
    expect(screen.queryByText('In use')).toBeNull();
  });

  it('returns to the exact pending run after deferring the quality check', async () => {
    const job = {
      id: 17, run_id: 48, printer_id: 1, print_name: 'Cone', status: 'completed',
      confirm_requested: true, user_verdict: null,
    };
    const runs: (string | null)[] = [];
    server.use(
      http.get('/api/v1/archives/last-per-printer', () => HttpResponse.json([job])),
      http.get('/api/v1/archives/17', ({ request }) => {
        runs.push(new URL(request.url).searchParams.get('run_id'));
        return HttpResponse.json(job);
      }),
    );
    setup(1, true, { state: 'IDLE' });
    const button = await screen.findByRole('button', { name: 'How did it come out?' });
    const user = userEvent.setup();
    await user.click(button);
    const dialog = within(await screen.findByRole('dialog', { name: 'How did your print come out?' }));
    await dialog.findByText('Cone');
    expect(runs).toEqual(['48']);
    await user.click(dialog.getByRole('button', { name: 'Reject' }));
    expect(dialog.getByRole('combobox', { name: 'Reject reason (optional)' })).toHaveFocus();
    await user.keyboard('{Escape}');
    expect(button).toHaveFocus();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(window.location.pathname).toBe('/');
  });

  it('shows a rejected part as rejected even though its print completed', async () => {
    server.use(http.get('/api/v1/archives/last-per-printer', () => HttpResponse.json([{
      id: 17, run_id: 48, printer_id: 1, print_name: 'Cone', status: 'completed',
      confirm_requested: true, user_verdict: 'reject',
    }])));
    setup(1, true, { state: 'FINISH' });
    expect(await screen.findByRole('link', { name: /Rejected.*Cone/ })).toBeVisible();
    expect(screen.queryByRole('button', { name: 'How did it come out?' })).toBeNull();
  });

  it('pins a slot for inspection, follows the active spool again, and opens the installed list', async () => {
    setup();
    fireEvent.click(await screen.findByRole('button', { name: 'A2 PETG' }));
    expect(screen.getByRole('button', { name: 'A2 PETG' })).toHaveAttribute('aria-expanded', 'true');
    fireEvent.click(screen.getByRole('button', { name: 'Follow active slot A1' }));
    const current = screen.getByRole('button', { name: 'A1 PLA' });
    expect(current).toHaveFocus();
    expect(current).toHaveAttribute('aria-current', 'true');
    expect(await within(current).findByText('284 g')).toBeVisible();
    expect(screen.getByText('In use')).toBeVisible();
    fireEvent.click(screen.getByRole('link', { name: 'Installed · Filament' }));
    expect(window.location.pathname + window.location.search).toBe('/inventory?installation=installed');
    expect(await screen.findByRole('button', { name: /Installed \d/ })).toHaveAttribute('aria-pressed', 'true');
    const home = screen.getByRole('link', { name: 'Home' });
    await waitFor(() => expect(home).toHaveAccessibleDescription(/Studio 1 · Planter 1 · 64%/));
  });

  it('copies just the visible feedback and note without URL, account or job details', async () => {
    window.history.replaceState({}, '', '/?search=unrelated-private-value');
    const copy = vi.spyOn(clipboard, 'copyTextToClipboard').mockResolvedValue(true);
    try {
      const { pause } = setup();
      await screen.findByText('Planter 1');
      fireEvent.click(screen.getByRole('button', { name: 'More' }));
      fireEvent.click(screen.getByRole('button', { name: 'UI feedback' }));
      const dialog = within(screen.getByRole('dialog', { name: 'UI feedback' }));
      const summary = dialog.getByText(/Bambuddy.*Home.*Focus.*×/).textContent;
      fireEvent.change(dialog.getByRole('textbox'), { target: { value: 'Hard to reach' } });
      expect(copy).not.toHaveBeenCalled();
      fireEvent.click(dialog.getByRole('button', { name: 'Copy' }));
      expect(await dialog.findByRole('button', { name: 'Copied!' })).toBeVisible();
      expect(copy).toHaveBeenCalledWith(summary + '\nHard to reach');
      expect(summary).not.toMatch(/unrelated-private-value|Planter 1|Studio 1|localhost|\?/);
      expect(pause).not.toHaveBeenCalled();
    } finally {
      copy.mockRestore();
    }
  });

  it('keeps shortcuts above More and dismisses one level at a time', async () => {
    const user = userEvent.setup();
    setup();
    const more = await screen.findByRole('button', { name: 'More' });
    await user.click(more);
    const drawer = screen.getByRole('dialog', { name: 'More' });
    const trigger = within(drawer).getByRole('button', { name: /keyboard shortcuts/i });
    await user.click(trigger);
    const shortcuts = screen.getByRole('dialog', { name: 'Keyboard Shortcuts' });
    expect(shortcuts).toHaveFocus();
    await user.keyboard('{Control>}k{/Control}');
    expect(screen.queryByRole('combobox', { name: 'Find a page' })).toBeNull();
    await user.tab();
    expect(within(shortcuts).getByRole('button', { name: 'Close' })).toHaveFocus();
    await user.tab();
    expect(within(shortcuts).getByRole('region')).toHaveFocus();
    await user.keyboard('{Escape}');
    expect(shortcuts).not.toBeInTheDocument();
    expect(trigger).toHaveFocus();
    await user.keyboard('{Escape}');
    expect(drawer).not.toHaveAttribute('aria-modal');
    expect(more).toHaveFocus();
  });

  it('finds destinations by keyboard, including a queue tab, without sending commands', async () => {
    const { pause } = setup();
    await screen.findByText('Planter 1');
    fireEvent.keyDown(document, { key: 'k', ctrlKey: true });
    const input = await screen.findByRole('combobox', { name: 'Find a page' });
    expect(input).toHaveFocus();
    fireEvent.change(input, { target: { value: 'not a page' } });
    expect(within(screen.getByRole('dialog')).queryByRole('option')).toBeNull();
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(window.location.pathname).toBe('/');
    fireEvent.change(input, { target: { value: 'queue history' } });
    expect(screen.getByRole('option', { name: /History/ })).toHaveAttribute('aria-selected', 'true');
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(window.location.pathname + window.location.search).toBe('/queue?tab=history');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(pause).not.toHaveBeenCalled();
  });
});
