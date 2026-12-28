/**
 * Restore on an archived spool inside an expanded group row of the table.
 * The group row passed a no-op to its members, so the button did nothing.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { screen, waitFor, fireEvent } from '@testing-library/react';
import { render } from '../utils';
import InventoryPageRouter from '../../pages/InventoryPage';
import { http, HttpResponse } from 'msw';
import { server } from '../mocks/server';

const baseSettings = {
  currency: 'USD',
  spoolman_enabled: false,
  date_format: 'system',
  dark_style: 'classic',
  dark_background: 'neutral',
  dark_accent: 'green',
  light_style: 'classic',
  light_background: 'neutral',
  light_accent: 'green',
  low_stock_threshold: 20.0,
};

const archivedSpool = {
    id: 2,
    material: 'PETG',
    subtype: null,
    brand: 'eSun',
    color_name: 'Blue',
    rgba: '0000FFFF',
    label_weight: 1000,
    core_weight: 250,
    weight_used: 500,
    weight_used_baseline: 0,
    slicer_filament: null,
    slicer_filament_name: null,
    nozzle_temp_min: null,
    nozzle_temp_max: null,
    note: null,
    added_full: null,
    last_used: null,
    encode_time: null,
    tag_uid: null,
    tray_uuid: null,
    data_origin: null,
    tag_type: null,
    archived_at: '2026-04-01T00:00:00Z',
    created_at: '2025-01-02T00:00:00Z',
    updated_at: '2025-01-02T00:00:00Z',
    k_profiles: [],
    cost_per_kg: null,
    last_scale_weight: null,
    last_weighed_at: null,
  };

describe('InventoryPage — restore inside a group row', () => {
  const restored: number[] = [];

  beforeEach(() => {
    restored.length = 0;
    server.use(
      http.get('/api/v1/settings/', () => HttpResponse.json(baseSettings)),
      http.get('/api/v1/inventory/spools', () =>
        // Only unused, unassigned spools are grouped.
        HttpResponse.json([
          { ...archivedSpool, weight_used: 0 },
          { ...archivedSpool, id: 3, weight_used: 0 },
        ]),
      ),
      http.get('/api/v1/inventory/assignments', () => HttpResponse.json([])),
      http.get('/api/v1/spoolman/settings', () => HttpResponse.json({ spoolman_enabled: 'false' })),
      http.post('/api/v1/inventory/spools/:id/restore', ({ params }) => {
        restored.push(Number(params.id));
        return HttpResponse.json({ ...archivedSpool, id: Number(params.id), archived_at: null });
      }),
    );
  });

  it('restores the spool whose button was clicked', async () => {
    render(<InventoryPageRouter />);

    fireEvent.click(await screen.findByRole('button', { name: 'Archived' }));
    fireEvent.click(screen.getByRole('button', { name: 'Group' }));
    const header = await screen.findByText('#2, #3');
    fireEvent.click(header.closest('tr')!);

    const buttons = await screen.findAllByTitle('Restore');
    fireEvent.click(buttons[0]);

    await waitFor(() => expect(restored).toHaveLength(1));
    expect([2, 3]).toContain(restored[0]);
  });
});

describe('InventoryPage — weight check on a group row', () => {
  beforeEach(() => {
    // Group on, and the (hidden by default) Weight Check column shown.
    vi.mocked(localStorage.getItem).mockImplementation((key: string) => {
      if (key === 'bambuddy-inventory-group') return 'true';
      if (key === 'bambuddy-inventory-columns') {
        return JSON.stringify([{ id: 'weight_check', label: 'Weight Check', visible: true }]);
      }
      return null;
    });
    // Two identical unopened spools, each weighed at exactly its own weight
    // (1000 g filament + 250 g core).
    const weighed = { ...archivedSpool, archived_at: null, weight_used: 0, last_scale_weight: 1250 };
    server.use(
      http.get('/api/v1/settings/', () => HttpResponse.json(baseSettings)),
      http.get('/api/v1/inventory/spools', () =>
        HttpResponse.json([
          { ...weighed, id: 2 },
          { ...weighed, id: 3 },
        ]),
      ),
      http.get('/api/v1/inventory/assignments', () => HttpResponse.json([])),
      http.get('/api/v1/spoolman/settings', () => HttpResponse.json({ spoolman_enabled: 'false' })),
    );
  });

  afterEach(() => {
    vi.mocked(localStorage.getItem).mockReset();
  });

  it('shows no mismatch or Sync on the group row; each spool keeps its own check', async () => {
    render(<InventoryPageRouter />);

    const header = await screen.findByText('#2, #3');
    // The first spool's 1250 g against the group's 2500 g read as a mismatch.
    expect(screen.queryByTitle(/mismatch!/)).not.toBeInTheDocument();
    expect(screen.queryByTitle('Sync: trust scale weight and reset tracking')).not.toBeInTheDocument();

    fireEvent.click(header.closest('tr')!);
    expect(await screen.findAllByTitle(/within tolerance/)).toHaveLength(2);
  });
});
