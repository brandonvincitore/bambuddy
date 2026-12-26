import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, screen, within } from '@testing-library/react';
import { Link, Outlet, Route, Routes } from 'react-router-dom';
import { http, HttpResponse } from 'msw';
import { render } from '../utils';
import { server } from '../mocks/server';
import { api, setAuthToken } from '../../api/client';
import InventoryPage from '../../pages/InventoryPage';

const initialResizeObserver = window.ResizeObserver;
const baseSpool = {
  material: 'PLA', subtype: 'Matte', brand: 'Bambu Lab', label_weight: 1000, core_weight: 250,
  archived_at: null, storage_location: null, k_profiles: [], created_at: '2026-01-01T00:00:00Z',
};
const spools = [
  { ...baseSpool, id: 1, color_name: 'Ivory', rgba: 'F5EFE3FF', weight_used: 0 },
  { ...baseSpool, id: 2, color_name: 'Copper', rgba: 'C66039FF', weight_used: 716 },
  { ...baseSpool, id: 3, color_name: 'Ivory', rgba: 'F5EFE3FF', weight_used: 0 },
  { ...baseSpool, id: 4, color_name: 'Sage', rgba: '9CB699FF', weight_used: 88 },
  { ...baseSpool, id: 5, color_name: 'Teal', rgba: '008080FF', weight_used: 540 },
];
const assignments = [
  { spool_id: 4, printer_id: 1, printer_name: 'Studio', ams_id: 128, tray_id: 0 },
  { spool_id: 2, printer_id: 1, printer_name: 'Studio', ams_id: 0, tray_id: 0 },
];

function signIn(spoolman: boolean, permissions = ['inventory:read']) {
  setAuthToken('inventory-test');
  server.use(
    http.get('/api/v1/auth/status', () => HttpResponse.json({ auth_enabled: true, requires_setup: false })),
    http.get('/api/v1/auth/me', () => HttpResponse.json({
      id: 2, username: 'reader', is_admin: false, permissions,
    })),
    http.get('/api/v1/settings/ui-flags', () => HttpResponse.json({ spoolman_enabled: spoolman })),
  );
}

function renderInventory(mobile = false) {
  if (mobile) {
    const matchMedia = window.matchMedia;
    vi.spyOn(window, 'matchMedia').mockImplementation(query => ({
      ...matchMedia(query), matches: query === '(max-width: 767px)',
    }));
  }
  render(
    <Routes>
      <Route element={<>
        <Link to="/?installation=stored">Find storage</Link>
        <Outlet context={{ active: true, preferenceKey: 'workspace:test' }} />
      </>}>
        <Route index element={<InventoryPage />} />
      </Route>
    </Routes>,
  );
}

describe('Workspace filament inventory', () => {
  beforeEach(() => {
    vi.mocked(localStorage.getItem).mockReturnValue(null);
    server.use(
      http.get('/api/v1/settings/spoolman', () => HttpResponse.json({ spoolman_enabled: 'false', spoolman_url: '' })),
      http.get('/api/v1/inventory/spools', () => HttpResponse.json(spools)),
      http.get('/api/v1/inventory/assignments', () => HttpResponse.json(assignments)),
    );
  });

  afterEach(() => {
    setAuthToken(null);
    window.history.replaceState({}, '', '/');
    window.ResizeObserver = initialResizeObserver;
    vi.restoreAllMocks();
  });

  it('does not query either inventory when a direct link lacks inventory read access', async () => {
    signIn(true, []);
    const localSpools = vi.spyOn(api, 'getSpools');
    const spoolmanSpools = vi.spyOn(api, 'getSpoolmanInventorySpools');
    window.history.replaceState({}, '', '/?installation=installed');
    renderInventory();
    expect(await screen.findByText('You do not have permission to access this page.')).toBeVisible();
    expect(localSpools).not.toHaveBeenCalled();
    expect(spoolmanSpools).not.toHaveBeenCalled();
  });

  it('uses the UI flag and Spoolman slots without settings or local assignment permission', async () => {
    signIn(true);
    const integration = vi.spyOn(api, 'getSpoolmanSettings');
    const localSpools = vi.spyOn(api, 'getSpools');
    const localAssignments = vi.spyOn(api, 'getAssignments');
    server.use(
      http.get('/api/v1/spoolman/inventory/spools', () => HttpResponse.json(spools.slice(0, 2))),
      http.get('/api/v1/spoolman/inventory/slot-assignments/all', () => HttpResponse.json([
        { printer_id: 1, printer_name: 'Studio', ams_id: 0, tray_id: 0, spoolman_spool_id: 2 },
      ])),
    );
    window.history.replaceState({}, '', '/?installation=installed');
    renderInventory();
    expect(await screen.findByRole('button', { name: 'Installed 1' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByText('Copper')).toBeVisible();
    expect(screen.queryByText('Ivory')).toBeNull();
    expect(integration).not.toHaveBeenCalled();
    expect(localSpools).not.toHaveBeenCalled();
    expect(localAssignments).not.toHaveBeenCalled();
  });

  it('requires an explicit choice to view all when the reader cannot distinguish stored spools', async () => {
    signIn(false);
    const integration = vi.spyOn(api, 'getSpoolmanSettings');
    const localAssignments = vi.spyOn(api, 'getAssignments');
    window.history.replaceState({}, '', '/?installation=stored');
    renderInventory();
    expect(await screen.findByText('You need permission to view printer slot assignments.')).toBeVisible();
    expect(screen.queryByText('Teal')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Show all spools' }));
    expect(await screen.findByText('Teal')).toBeVisible();
    expect(screen.getByText('Copper')).toBeVisible();
    expect(screen.queryByRole('heading', { name: /In storage/ })).toBeNull();
    expect(window.location.search).toBe('');
    expect(integration).not.toHaveBeenCalled();
    expect(localAssignments).not.toHaveBeenCalled();
  });

  it('resolves the source from UI settings if the integration endpoint fails', async () => {
    const localSpools = vi.spyOn(api, 'getSpools');
    server.use(
      http.get('/api/v1/settings/spoolman', () => new HttpResponse(null, { status: 503 })),
      http.get('/api/v1/settings/', () => HttpResponse.json({ spoolman_enabled: true })),
      http.get('/api/v1/spoolman/inventory/spools', () => HttpResponse.json(spools.slice(0, 2))),
      http.get('/api/v1/spoolman/inventory/slot-assignments/all', () => HttpResponse.json([])),
    );
    renderInventory();
    expect(await screen.findByRole('button', { name: 'In storage 2' })).toBeVisible();
    expect(localSpools).not.toHaveBeenCalled();
  });

  it('waits for a known inventory source and retries without falling back to local inventory', async () => {
    const localSpools = vi.spyOn(api, 'getSpools');
    server.use(
      http.get('/api/v1/settings/spoolman', () => new HttpResponse(null, { status: 503 })),
      http.get('/api/v1/settings/', () => HttpResponse.json({})),
    );
    renderInventory();
    expect(await screen.findByText('Could not load spools.')).toBeVisible();
    expect(localSpools).not.toHaveBeenCalled();
    server.use(http.get('/api/v1/settings/spoolman', () => HttpResponse.json({ spoolman_enabled: 'false' })));
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByRole('button', { name: 'All 5' })).toBeVisible();
  });

  it('retries a failed slot lookup in place without showing unfiltered rows', async () => {
    server.use(http.get('/api/v1/inventory/assignments', () => new HttpResponse(null, { status: 503 })));
    window.history.replaceState({}, '', '/?installation=installed');
    renderInventory();
    expect(await screen.findByText('Could not load printer slot assignments.')).toBeVisible();
    expect(screen.queryByText('Teal')).toBeNull();
    server.use(http.get('/api/v1/inventory/assignments', () => HttpResponse.json(assignments)));
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByRole('button', { name: 'Installed 2' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByText('Copper')).toBeVisible();
    expect(screen.queryByText('Teal')).toBeNull();
  });

  it('activates storage on same-page Finder jumps from Forecast and Archived', async () => {
    window.history.replaceState({}, '', '/?installation=stored');
    renderInventory();
    await screen.findByRole('button', { name: 'In storage 3' });
    const forecast = screen.getByRole('button', { name: 'Forecast' });
    const finder = screen.getByRole('link', { name: 'Find storage' });
    fireEvent.click(forecast);
    expect(forecast).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(finder);
    expect(await screen.findByRole('button', { name: 'In storage 3' })).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(screen.getByRole('button', { name: 'Filters' }));
    fireEvent.click(screen.getByRole('button', { name: 'Archived' }));
    expect(screen.queryByRole('button', { name: 'In storage 3' })).toBeNull();
    fireEvent.click(finder);
    expect(await screen.findByRole('button', { name: 'In storage 3' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByText('Teal')).toBeVisible();
    expect(screen.queryByText('Copper')).toBeNull();
  });

  it('filters low stock from the summary without losing the installed or stored scope', async () => {
    server.use(http.get('/api/v1/inventory/spools', () => HttpResponse.json(spools.map(spool =>
      spool.id === 2 || spool.id === 5 ? { ...spool, low_stock_threshold_pct: 50 } : spool))));
    renderInventory(true);
    fireEvent.click(await screen.findByRole('button', { name: 'Installed 2' }));
    const low = screen.getByRole('button', { name: 'Low Stock · 2' });
    fireEvent.click(low);
    expect(low).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('button', { name: 'Installed 1' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.queryByText('Sage')).toBeNull();
    expect(screen.getByText('Copper')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'In storage 1' }));
    expect(screen.getByText('Teal')).toBeVisible();
    fireEvent.click(low);
    expect(low).toHaveAttribute('aria-pressed', 'false');
    expect(screen.getByRole('button', { name: 'In storage 3' })).toHaveAttribute('aria-pressed', 'true');
  });

  it('shows location counts for the current search, including matches outside the chosen section', async () => {
    renderInventory();
    fireEvent.click(await screen.findByRole('button', { name: 'Installed 2' }));
    expect(screen.queryByRole('heading', { name: /In storage/ })).toBeNull();
    expect(screen.getByRole('heading', { name: /Installed 2 Studio/ })).toBeVisible();
    fireEvent.change(screen.getByRole('textbox', { name: /Search spools/ }), { target: { value: 'ivory' } });
    expect(screen.getByText('No results found')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Installed 0' })).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(screen.getByRole('button', { name: 'In storage 2' }));
    expect(screen.getByRole('heading', { name: 'In storage 2' })).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Clear filters' }));
    expect(screen.getByRole('button', { name: 'All 5' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('heading', { name: 'In storage 3' })).toBeVisible();
  });

  it('resets pagination and bulk selection when the location changes and clears the scope for archives', async () => {
    server.use(http.get('/api/v1/inventory/spools', () => HttpResponse.json([
      ...spools, ...Array.from({ length: 12 }, (_, i) => ({ ...spools[0], id: i + 6 })),
      { ...spools[4], id: 18, archived_at: '2026-02-04T12:00:00Z' },
    ])));
    renderInventory();
    await screen.findByRole('button', { name: 'All 17' });
    fireEvent.click(screen.getByRole('button', { name: 'Table' }));
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    expect(screen.getByText('Page 2 of 2')).toBeVisible();
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select all visible' }));
    expect(screen.getByText('2 selected')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Installed 2' }));
    expect(screen.queryByText('2 selected')).toBeNull();
    expect(screen.getAllByRole('checkbox', { name: 'Select row' })).toHaveLength(2);
    fireEvent.click(screen.getByRole('button', { name: 'All 17' }));
    expect(screen.getByText('Page 1 of 2')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'In storage 15' }));
    fireEvent.click(screen.getByRole('button', { name: 'Filters' }));
    fireEvent.click(screen.getByRole('button', { name: 'Archived' }));
    expect(screen.queryByRole('button', { name: 'In storage 15' })).toBeNull();
    expect(screen.getAllByRole('checkbox', { name: 'Select row' })).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: 'Active' }));
    expect(screen.getByRole('button', { name: 'All 17' })).toHaveAttribute('aria-pressed', 'true');
  });

  it('keeps weights, slots, configurable details and sorting available in the phone table', async () => {
    renderInventory(true);
    await screen.findByRole('button', { name: 'All 5' });
    fireEvent.click(screen.getByRole('button', { name: 'Table' }));
    const copper = screen.getByRole('button', { name: /Copper A1/ });
    expect(copper).toHaveTextContent('284g');
    expect(copper).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(copper);
    expect(copper).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByText('Studio A1')).toBeVisible();
    expect(screen.getByText('Label Weight')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Copy Spool' })).toBeVisible();
    expect(screen.getByRole('button', { name: 'Reset counter' })).toBeVisible();
    fireEvent.click(copper);
    expect(screen.queryByRole('button', { name: 'Copy Spool' })).toBeNull();

    const sort = screen.getByRole('combobox', { name: 'Sort' });
    const rows = () => within(screen.getByRole('table')).getAllByRole('button');
    fireEvent.change(sort, { target: { value: 'net:desc' } });
    expect(rows()[0]).toHaveTextContent('Sage');
    expect(rows()[0]).toHaveTextContent('HT-A');
    expect(rows()[1]).toHaveTextContent('Copper');
    expect(rows()[2]).toHaveTextContent('Ivory');
    fireEvent.change(sort, { target: { value: '' } });
    expect(rows()[0]).toHaveTextContent('Copper');
  });

  it('shows configured fields under a disclosure on small tablets and restores the wide table on resize', async () => {
    vi.mocked(localStorage.getItem).mockImplementation(key => key === 'bambuddy-inventory-columns'
      ? JSON.stringify([{ id: 'gross', visible: true }, { id: 'last_dried', visible: false }]) : null);
    let resize: (width: number) => void;
    window.ResizeObserver = class {
      callback: ResizeObserverCallback;
      constructor(callback: ResizeObserverCallback) { this.callback = callback; }
      observe(target: Element) {
        if (!target.classList.contains('ws-inventory')) return;
        resize = width => this.callback([{ target, contentRect: { width } } as ResizeObserverEntry], this);
      }
      unobserve() {}
      disconnect() {}
    };
    renderInventory();
    await screen.findByRole('button', { name: 'All 5' });
    fireEvent.click(screen.getByRole('button', { name: 'Table' }));
    act(() => resize(850));
    fireEvent.click(screen.getByRole('button', { name: /Copper A1/ }));
    expect(screen.getByText('Gross')).toBeVisible();
    expect(screen.queryByText('Last dried')).toBeNull();
    act(() => resize(1200));
    expect(screen.getByRole('columnheader', { name: 'Gross' })).toBeVisible();
    expect(screen.queryByRole('columnheader', { name: 'Last dried' })).toBeNull();
    expect(screen.queryByRole('button', { name: /Copper A1/ })).toBeNull();
  });

  it('keeps group totals and per-spool selection separate in the phone table', async () => {
    renderInventory(true);
    fireEvent.click(await screen.findByRole('button', { name: 'In storage 3' }));
    fireEvent.click(screen.getByRole('button', { name: 'Table' }));
    fireEvent.click(screen.getByRole('button', { name: 'Group' }));
    const group = screen.getByRole('button', { name: /Ivory/ });
    expect(group).toHaveTextContent('2000g');
    expect(screen.getByRole('heading', { name: 'In storage 3' })).toBeVisible();
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select group' }));
    expect(screen.getByText('2 selected')).toBeVisible();
    fireEvent.click(group);
    expect(screen.getAllByRole('button', { name: /Ivory/ })).toHaveLength(3);
    const members = screen.getAllByRole('checkbox', { name: 'Select row' });
    expect(members[0]).toBeChecked();
    expect(members[1]).toBeChecked();
    expect(members[2]).not.toBeChecked();
    fireEvent.click(members[1]);
    expect(screen.getByText('1 selected')).toBeVisible();
  });
});
