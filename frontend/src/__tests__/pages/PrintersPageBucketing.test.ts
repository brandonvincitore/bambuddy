import { createElement } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { http, HttpResponse } from 'msw';
import type { HMSError } from '../../api/client';
import { PrintersPage } from '../../pages/PrintersPage';
import { server } from '../mocks/server';
import { render, screen } from '../utils';

const knownFault: HMSError = {
  code: '0x4057',
  attr: 0x0300_4057,
  severity: 1,
  full_code: '03004057',
  description: 'Z-axis step loss detected.',
};
const cancelEcho: HMSError = {
  // The H2S post-cancel echo 0C00-0100-0002-001B has no catalog description.
  code: '0x2001b',
  attr: 0x0C00_0100,
  severity: 2,
  full_code: '0C0001000002001B',
  description: null,
};
const actionableFault: HMSError = {
  // The H2C reports actions for this uncataloged code (#1840).
  code: '0x809c',
  attr: 0x0500_809C,
  severity: 3,
  actions: ['IGNORE_RESUME', 'PROBLEM_SOLVED_RESUME'],
};

describe('PrintersPage status bucketing', () => {
  afterEach(() => {
    vi.mocked(localStorage.getItem).mockReset();
  });

  it.each([
    ['post-cancel without HMS', 'FAILED', [], true, 'Finished'],
    ['failed with a known HMS code', 'FAILED', [knownFault], true, 'Problem'],
    ['post-cancel with an unknown HMS code', 'FAILED', [cancelEcho], true, 'Finished'],
    ['paused with an actionable HMS code', 'PAUSE', [actionableFault], true, 'Problem'],
    ['completed', 'FINISH', undefined, true, 'Finished'],
    ['disconnected with a known HMS code', 'FAILED', [knownFault], false, 'Offline'],
  ] as const)('groups a printer that is %s', async (_scenario, state, hms_errors, connected, group) => {
    vi.mocked(localStorage.getItem).mockImplementation((key) => key === 'printerSortBy' ? 'status' : null);
    server.use(
      http.get('/api/v1/printers/', () => HttpResponse.json([{ id: 1, name: 'Workshop printer', model: 'X1C', enabled: true }])),
      http.get('/api/v1/printers/:id/status', () => HttpResponse.json({ connected, state, hms_errors, vt_tray: [] })),
    );

    render(createElement(PrintersPage));

    const count = await screen.findByText((_, element) =>
      element?.tagName === 'SPAN' && element.textContent === `1 ${group.toLowerCase()}`,
    );
    expect(count).toBeInTheDocument();
    expect(await screen.findByRole('heading', { name: `${group} (1)` })).toBeInTheDocument();
    if (group !== 'Problem') {
      expect(screen.queryByText((_, element) =>
        element?.tagName === 'SPAN' && element.textContent === '1 problem',
      )).not.toBeInTheDocument();
    }
  });
});
