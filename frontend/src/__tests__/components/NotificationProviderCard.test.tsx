import { describe, expect, it, vi } from 'vitest';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { NotificationProviderCard } from '../../components/NotificationProviderCard';
import type { NotificationProvider } from '../../api/client';
import { server } from '../mocks/server';
import { render, screen, waitFor, within } from '../utils';

function providerWith(overrides: Partial<NotificationProvider> = {}): NotificationProvider {
  // Older providers may omit newer event fields.
  return {
    id: 17,
    name: 'Workshop alerts',
    provider_type: 'homeassistant',
    enabled: true,
    config: {},
    on_print_start: true,
    on_print_complete: true,
    ...overrides,
  } as NotificationProvider;
}

function captureUpdates() {
  const updates: unknown[] = [];
  server.use(http.patch('*/api/v1/notifications/17', async ({ request }) => {
    updates.push(await request.json());
    return HttpResponse.json({ id: 17 });
  }));
  return updates;
}

describe('NotificationProviderCard', () => {
  it.each([true, false])('shows the provider and can change its enabled state from %s', async (enabled) => {
    const user = userEvent.setup();
    const updates = captureUpdates();
    render(<NotificationProviderCard provider={providerWith({ provider_type: 'telegram', enabled })} onEdit={vi.fn()} />);

    expect(screen.getByRole('heading', { name: 'Workshop alerts' })).toBeVisible();
    expect(screen.getByText('Telegram')).toBeVisible();
    if (enabled) {
      expect(screen.getByText('Start')).toBeVisible();
      expect(screen.getByText('Complete')).toBeVisible();
    } else {
      expect(screen.queryByText('Start')).toBeNull();
      expect(screen.queryByText('Complete')).toBeNull();
    }
    const toggle = screen.getByRole('switch', { checked: enabled });
    await user.click(toggle);
    await waitFor(() => expect(updates).toEqual([{ enabled: !enabled }]));
  });

  it('opens the editor for the displayed Home Assistant provider', async () => {
    const user = userEvent.setup();
    const onEdit = vi.fn();
    const provider = providerWith();
    render(<NotificationProviderCard provider={provider} onEdit={onEdit} />);

    expect(screen.getByText('Home Assistant')).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Event Settings' }));
    await user.click(screen.getByRole('button', { name: 'Edit' }));
    expect(onEdit).toHaveBeenCalledExactlyOnceWith(provider);
  });

  it.each([
    ['Print Started', 'on_print_start', true],
    ['Print Completed', 'on_print_complete', true],
    ['Bed Cooled', 'on_bed_cooled', false],
    ['First Layer Complete', 'on_first_layer_complete', false],
    ['AMS Humidity High', 'on_ams_humidity_high', false],
    ['AMS Temperature High', 'on_ams_temperature_high', false],
    ['AMS-HT Humidity High', 'on_ams_ht_humidity_high', false],
    ['AMS-HT Temperature High', 'on_ams_ht_temperature_high', false],
    ['Job Added', 'on_queue_job_added', false],
    ['Job Assigned', 'on_queue_job_assigned', false],
    ['Job Started', 'on_queue_job_started', false],
    ['Job Waiting', 'on_queue_job_waiting', true],
    ['Job Skipped', 'on_queue_job_skipped', true],
    ['Job Failed', 'on_queue_job_failed', true],
    ['Queue Complete', 'on_queue_completed', false],
  ] as const)('shows %s settings and only updates %s when toggled', async (label, field, initial) => {
    const user = userEvent.setup();
    const updates = captureUpdates();
    const onEdit = vi.fn();
    const view = render(<NotificationProviderCard provider={providerWith()} onEdit={onEdit} />);

    await user.click(screen.getByRole('button', { name: 'Event Settings' }));
    const row = screen.getByText(label, { selector: 'p' }).closest('div.flex')!;
    const toggle = within(row).getByRole('switch');
    expect(toggle).toHaveAttribute('aria-checked', String(initial));
    await user.click(toggle);
    await waitFor(() => expect(updates).toEqual([{ [field]: !initial }]));

    view.rerender(<NotificationProviderCard provider={providerWith({ [field]: !initial })} onEdit={onEdit} />);
    expect(toggle).toHaveAttribute('aria-checked', String(!initial));
    await user.click(toggle);
    await waitFor(() => expect(updates).toEqual([{ [field]: !initial }, { [field]: initial }]));
  });
});
