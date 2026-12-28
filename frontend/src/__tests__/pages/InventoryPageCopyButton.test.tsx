/**
 * Tests for the copy-spool button in InventoryPage.
 *
 * Three callsites — table-row, card, and grouped-view inner row — each wire
 * onCopy from the page-level setFormModal({ spool, mode: 'copy' }) state.
 * These tests cover the two visually distinct components (SpoolTableRow and
 * SpoolCard). The grouped-view path is SpoolTableGroup which renders inner
 * SpoolTableRow rows with onCopy={onCopy ? () => onCopy(spool) : undefined} —
 * a one-line forward of the same callback the table-row test already
 * exercises end-to-end.
 */

import { describe, it, expect, beforeEach } from 'vitest';
import { screen, waitFor, fireEvent } from '@testing-library/react';
import { render } from '../utils';
import InventoryPageRouter from '../../pages/InventoryPage';
import { http, HttpResponse } from 'msw';
import { server } from '../mocks/server';

const baseSpool = {
  subtype: null,
  brand: 'eSun',
  color_name: 'Blue',
  rgba: '0000FFFF',
  extra_colors: null,
  effect_type: null,
  label_weight: 1000,
  core_weight: 250,
  core_weight_catalog_id: null,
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
  archived_at: null,
  created_at: '2025-01-01T00:00:00Z',
  updated_at: '2025-01-01T00:00:00Z',
  k_profiles: [] as never[],
  cost_per_kg: null,
  last_scale_weight: null,
  last_weighed_at: null,
  storage_location: null,
  category: null,
  low_stock_threshold_pct: null,
  spoolman_id: null,
  spoolman_filament_id: null,
};

const MOCK_SPOOL = {
  ...baseSpool,
  id: 5,
  material: 'PETG',
  weight_used: 400,
};

const MOCK_SETTINGS = {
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

beforeEach(() => {
  server.use(
    http.get('/api/v1/settings/', () => HttpResponse.json(MOCK_SETTINGS)),
    http.get('/api/v1/settings/spoolman', () =>
      HttpResponse.json({
        spoolman_enabled: 'false',
        spoolman_url: '',
        spoolman_sync_mode: 'auto',
        spoolman_disable_weight_sync: 'false',
        spoolman_report_partial_usage: 'true',
      })
    ),
    http.get('/api/v1/inventory/spools', () => HttpResponse.json([MOCK_SPOOL])),
    http.get('/api/v1/inventory/assignments', () => HttpResponse.json([])),
    http.get('/api/v1/inventory/catalog', () => HttpResponse.json([])),
    // SpoolFormModal kicks off these fetches the moment it opens. Without
    // handlers MSW would passthrough to the real network and ECONNREFUSED;
    // those promises then resolve after the test environment is torn down,
    // surfacing as an unhandled rejection in the modal's setState finally.
    http.get('/api/v1/cloud/status', () =>
      HttpResponse.json({ is_authenticated: false })
    ),
    http.get('/api/v1/cloud/local-presets', () =>
      HttpResponse.json({ filament: [], printer: [], process: [] })
    ),
    http.get('/api/v1/local-presets/', () =>
      HttpResponse.json({ filament: [], printer: [], process: [] })
    ),
    http.get('/api/v1/cloud/builtin-filaments', () => HttpResponse.json([])),
    http.get('/api/v1/inventory/color-catalog', () => HttpResponse.json([])),
    http.get('/api/v1/inventory/colors', () => HttpResponse.json([])),
    http.get('/api/v1/inventory/spool-catalog', () => HttpResponse.json([])),
    http.get('/api/v1/printers/', () => HttpResponse.json([])),
  );
});

describe('InventoryPage — copy button', () => {
  it('opens SpoolFormModal in "Copy Spool" mode when the copy button in the table row is clicked', async () => {
    render(<InventoryPageRouter />);

    await waitFor(() => {
      expect(screen.getAllByText('PETG').length).toBeGreaterThan(0);
    });

    const copyButtons = await screen.findAllByTitle('Copy Spool');

    fireEvent.click(copyButtons[0]);

    await waitFor(() => {
      expect(screen.getByRole('heading', { name: 'Copy Spool' })).toBeInTheDocument();
    });
  });

  it('opens SpoolFormModal in "Copy Spool" mode when the copy button in the cards view is clicked', async () => {
    render(<InventoryPageRouter />);

    await waitFor(() => {
      expect(screen.getAllByText('PETG').length).toBeGreaterThan(0);
    });

    fireEvent.click(screen.getByRole('button', { name: /^Cards$/ }));

    const copyButtons = await screen.findAllByTitle('Copy Spool');
    fireEvent.click(copyButtons[0]);

    await waitFor(() => {
      expect(screen.getByRole('heading', { name: 'Copy Spool' })).toBeInTheDocument();
    });
  });
});
