import { createElement, useEffect } from 'react';
import { useQueryClient, type QueryClient } from '@tanstack/react-query';
import { expect, it } from 'vitest';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { PrintersPage } from '../../pages/PrintersPage';
import { formatDryingMinutes } from '../../utils/dryingPlan';
import { server } from '../mocks/server';
import { act, render, screen, waitFor } from '../utils';

const pro = {
  id: 0, module_type: 'n3f', humidity: 30, temp: 33, serial_number: 'AMS00',
  dry_time: 0, dry_status: 0, dry_sub_status: 0, dry_sf_reason: [],
  tray: [{ id: 0, tray_type: 'PLA', tray_color: 'FF0000FF', state: 10 }],
};
const ht = { ...pro, id: 128, module_type: 'n3s', is_ams_ht: true, serial_number: 'AMS128' };

function mockStatus(ams: (typeof pro)[]) {
  server.use(http.get('/api/v1/printers/1/status', () => HttpResponse.json({
    connected: true, state: 'IDLE', temperatures: { nozzle: 25, bed: 25, chamber: 25 },
    supports_drying: true, tray_now: 255, vt_tray: [], ams,
  })));
}

function PrintersWithClient({ onClient }: { onClient: (client: QueryClient) => void }) {
  const client = useQueryClient();
  useEffect(() => onClient(client), [client, onClient]);
  return createElement(PrintersPage);
}

async function openDryer(user: ReturnType<typeof userEvent.setup>, index = 0) {
  await user.click((await screen.findAllByTitle('Start Drying'))[index]);
  await waitFor(() => expect(screen.getByTestId('drying-start-confirm')).toBeEnabled());
}

it.each([
  [0, 65, 65, 12],
  [1, 85, 75, 18],
])('applies spool presets and clamps typed values to dryer %i boundaries', async (index, max, tpuTemp, tpuHours) => {
  mockStatus([pro, ht, { ...pro, id: 1, module_type: 'ams', serial_number: 'AMS01' }]);
  const user = userEvent.setup();
  render(createElement(PrintersPage));
  expect(await screen.findAllByTitle('Start Drying')).toHaveLength(2);
  await openDryer(user, index);

  await user.click(screen.getByRole('button', { name: 'Filament' }));
  await user.click(screen.getByRole('button', { name: 'TPU' }));
  const temp = screen.getByRole('spinbutton', { name: 'Temperature (°C)' });
  expect(temp).toHaveValue(tpuTemp);
  expect(screen.getByRole('spinbutton', { name: 'Duration (h)' })).toHaveValue(tpuHours);

  const slider = screen.getByRole('slider', { name: 'Temperature' });
  for (const [typed, settled] of [[30, 45], [45, 45], [56, 56], [max, max], [100, max]]) {
    await user.clear(temp);
    await user.type(temp, String(typed));
    await user.tab();
    expect(temp).toHaveValue(settled);
    expect(slider).toHaveValue(String(settled));
  }
});

it('resets rotation between dryers and sends it off if filament loads after the user enabled it', async () => {
  mockStatus([pro, ht]);
  const starts: URLSearchParams[] = [];
  server.use(http.post('/api/v1/printers/1/drying/start', ({ request }) => {
    starts.push(new URL(request.url).searchParams);
    return HttpResponse.json({ status: 'drying_started', ams_id: 128 });
  }));
  let client!: QueryClient;
  const user = userEvent.setup();
  render(createElement(PrintersWithClient, { onClient: (value) => { client = value; } }));
  await openDryer(user);

  const rotation = () => screen.getByRole('switch', { name: 'Rotate spool during drying' });
  expect(rotation()).toHaveAttribute('aria-checked', 'false');
  await user.click(rotation());
  expect(rotation()).toBeChecked();
  await user.keyboard('{Escape}');
  await openDryer(user, 1);
  expect(rotation()).toBeEnabled();
  expect(rotation()).not.toBeChecked();
  await user.click(rotation());
  expect(rotation()).toBeChecked();

  mockStatus([pro, { ...ht, tray: [{ ...ht.tray[0], state: 11 }] }]);
  await act(() => client.invalidateQueries({ queryKey: ['printerStatus', 1] }));
  await waitFor(() => expect(rotation()).toBeDisabled());
  expect(rotation()).not.toBeChecked();

  await user.click(screen.getByTestId('drying-start-confirm'));
  await waitFor(() => expect(starts).toHaveLength(1));
  expect(starts[0].get('ams_id')).toBe('128');
  expect(starts[0].get('rotate_tray')).toBe('false');
});

it.each([[0, '0m'], [1, '1m'], [59, '59m'], [60, '1h 0m'], [90, '1h 30m'], [720, '12h 0m']])(
  'formats %i minutes left as %s',
  (minutes, expected) => expect(formatDryingMinutes(minutes)).toBe(expected),
);
