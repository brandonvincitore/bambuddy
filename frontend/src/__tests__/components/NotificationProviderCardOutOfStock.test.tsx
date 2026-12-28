/**
 * Tests for the "Filament Out of Stock" badge and toggle on NotificationProviderCard (#3590).
 */

import { describe, it, expect, vi } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { render } from '../utils';
import { server } from '../mocks/server';
import { NotificationProviderCard } from '../../components/NotificationProviderCard';
import { buildNotificationProvider as buildProvider } from './fixtures/notificationProvider';

describe('NotificationProviderCard — filament out of stock (#3590)', () => {
  it('shows the Out of stock badge when enabled', async () => {
    render(<NotificationProviderCard provider={buildProvider({ on_filament_out_of_stock: true })} onEdit={vi.fn()} />);
    expect(await screen.findByText('Out of stock')).toBeInTheDocument();
  });

  it('hides the badge when disabled', async () => {
    render(<NotificationProviderCard provider={buildProvider()} onEdit={vi.fn()} />);
    await screen.findByText('Test Provider');
    expect(screen.queryByText('Out of stock')).not.toBeInTheDocument();
  });

  it('toggling sends on_filament_out_of_stock', async () => {
    let captured: Record<string, unknown> | null = null;
    server.use(
      http.patch('*/api/v1/notifications/1', async ({ request }) => {
        captured = (await request.json()) as Record<string, unknown>;
        return HttpResponse.json(buildProvider({ on_filament_out_of_stock: true }));
      }),
    );
    const user = userEvent.setup();
    render(<NotificationProviderCard provider={buildProvider()} onEdit={vi.fn()} />);
    await screen.findByText('Test Provider');
    await user.click(screen.getByRole('button', { name: /event settings/i }));
    const label = await screen.findByText('Filament Out of Stock');
    const toggle = label.closest('div')!.parentElement!.querySelector('[role="switch"]') as HTMLElement;
    expect(toggle).toHaveAttribute('aria-checked', 'false');
    await user.click(toggle);
    await waitFor(() => expect(captured).toEqual({ on_filament_out_of_stock: true }));
  });
});
