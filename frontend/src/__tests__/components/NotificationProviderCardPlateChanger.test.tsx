/**
 * Plate Changer Empty notification event on NotificationProviderCard (#3575).
 */

import { describe, it, expect, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { render } from '../utils';
import { server } from '../mocks/server';
import { NotificationProviderCard } from '../../components/NotificationProviderCard';
import { buildNotificationProvider as buildProvider } from './fixtures/notificationProvider';

describe('NotificationProviderCard — Plate Changer Empty', () => {
  it('shows the badge when the event is enabled', async () => {
    render(<NotificationProviderCard provider={buildProvider({ on_plate_changer_empty: true })} onEdit={vi.fn()} />);
    expect(await screen.findByText('Plate Changer')).toBeInTheDocument();
  });

  it('shows no badge when the event is disabled', async () => {
    render(<NotificationProviderCard provider={buildProvider()} onEdit={vi.fn()} />);
    await screen.findByText('Test Provider');
    expect(screen.queryByText('Plate Changer')).not.toBeInTheDocument();
  });

  it('renders a toggle reflecting the provider state', async () => {
    const user = userEvent.setup();
    render(<NotificationProviderCard provider={buildProvider({ on_plate_changer_empty: true })} onEdit={vi.fn()} />);

    await user.click(await screen.findByText(/event settings/i));

    const label = await screen.findByText('Plate Changer Empty');
    const row = label.closest('div')!.parentElement!;
    expect(within(row).getByRole('switch')).toHaveAttribute('aria-checked', 'true');
  });

  it('toggling sends on_plate_changer_empty in the PATCH payload', async () => {
    let captured: unknown = null;
    server.use(
      http.patch('*/api/v1/notifications/1', async ({ request }) => {
        captured = await request.json();
        return HttpResponse.json(buildProvider({ on_plate_changer_empty: true }));
      }),
    );

    const user = userEvent.setup();
    render(<NotificationProviderCard provider={buildProvider()} onEdit={vi.fn()} />);
    await user.click(await screen.findByText(/event settings/i));

    const label = await screen.findByText('Plate Changer Empty');
    const row = label.closest('div')!.parentElement!;
    await user.click(within(row).getByRole('switch'));

    await waitFor(() => expect(captured).not.toBeNull());
    expect(captured).toMatchObject({ on_plate_changer_empty: true });
  });
});
