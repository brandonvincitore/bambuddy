import { createElement } from 'react';
import { expect, it } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { PrintersPage } from '../../pages/PrintersPage';
import { server } from '../mocks/server';
import { render } from '../utils';

it('renders AMS fill from built-in inventory weights when available', async () => {
  // Each loaded tray has a distinct material label so the assertion checks its own fill bar.
  const slots = [
    { material: 'PLA', weight: 1000, used: 0, fill: '100%' },
    { material: 'PETG', weight: 1000, used: null, fill: undefined },
    { material: 'ASA', weight: 1000, used: 250, fill: '75%' },
    { material: 'ABS', weight: 1000, used: 1000, fill: '0%' },
    { material: 'PA', weight: 1000, used: 1200, fill: '0%' },
    { material: 'TPU', weight: 0, used: 0, fill: undefined },
    { material: 'PC', weight: 1000, used: 333, fill: '67%' },
    { material: 'PVA', weight: 1000, used: 0.1, fill: '100%' },
    { material: 'HIPS', weight: null, used: null, fill: undefined },
  ];
  const ams = [0, 1, 2].map((id) => ({
    id,
    tray: Array.from({ length: 4 }, (_, slot) => ({
      id: slot,
      tray_type: slots[id * 4 + slot]?.material ?? '',
      tray_color: 'FF0000FF',
      remain: -1,
    })),
  }));
  const assignments = slots.flatMap(({ weight, used, material }, index) => weight === null ? [] : [{
    printer_id: 1,
    ams_id: Math.floor(index / 4),
    tray_id: index % 4,
    spool_id: index + 1,
    spool: { id: index + 1, material, label_weight: weight, weight_used: used },
  }]);

  localStorage.removeItem('printerCardSize');
  server.use(
    http.get('/api/v1/printers/', () => HttpResponse.json([
      { id: 1, name: 'X1 Carbon', model: 'X1C', serial_number: 'SN1', enabled: true },
    ])),
    http.get('/api/v1/printers/:id/status', () => HttpResponse.json({
      connected: true, state: 'IDLE', temperatures: { nozzle: 25, bed: 25 }, ams, vt_tray: [],
    })),
    http.get('/api/v1/queue/', () => HttpResponse.json([])),
    http.get('/api/v1/settings/', () => HttpResponse.json({ spoolman_enabled: false })),
    http.get('/api/v1/settings/ui-flags', () => HttpResponse.json({ spoolman_enabled: false })),
    http.get('/api/v1/spoolman/status', () => HttpResponse.json({ enabled: false, connected: false })),
    http.get('/api/v1/inventory/assignments', () => HttpResponse.json(assignments)),
  );

  render(createElement(PrintersPage));

  await waitFor(() => {
    for (const { material, fill } of slots) {
      const tile = screen.getByText(material).parentElement;
      const fillBar = tile?.querySelector<HTMLElement>('[style*="width:"]');
      expect(fillBar?.style.width, material).toBe(fill);
    }
  });
});
