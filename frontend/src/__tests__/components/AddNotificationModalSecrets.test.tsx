/**
 * Saved provider secrets come back as a placeholder. The edit dialog keeps it
 * (sent back unchanged it keeps the secret), says so, lets typing replace it,
 * and tests an edited provider by its id so the backend fills in the secret.
 */

import { describe, it, expect } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { render } from '../utils';
import { server } from '../mocks/server';
import { AddNotificationModal } from '../../components/AddNotificationModal';
import type { NotificationProvider } from '../../api/client';
import { buildNotificationModalProvider } from './fixtures/notificationProvider';

const PLACEHOLDER = '********';

function provider(overrides: Partial<NotificationProvider>): NotificationProvider {
  return buildNotificationModalProvider({
    id: 7,
    name: 'Saved',
    provider_type: 'telegram',
    config: { bot_token: PLACEHOLDER, chat_id: '42' },
    created_at: '2026-10-13T00:00:00Z',
    updated_at: '2026-10-13T00:00:00Z',
    ...overrides,
  });
}

function captureTestConfig() {
  let body: Record<string, unknown> | null = null;
  server.use(
    http.post('*/api/v1/notifications/test-config', async ({ request }) => {
      body = (await request.json()) as Record<string, unknown>;
      return HttpResponse.json({ success: true, message: 'ok' });
    }),
  );
  return () => body;
}

describe('AddNotificationModal saved secrets', () => {
  it('tests an edited provider by its id, with the placeholder as it came', async () => {
    const getBody = captureTestConfig();
    const user = userEvent.setup();
    render(<AddNotificationModal provider={provider({})} onClose={() => undefined} />);

    await user.click(await screen.findByRole('button', { name: /test configuration/i }));

    await waitFor(() => expect(getBody()).toMatchObject({ provider_id: 7, config: { bot_token: PLACEHOLDER, chat_id: '42' } }));
  });

  it('tests a new provider without an id', async () => {
    const getBody = captureTestConfig();
    const user = userEvent.setup();
    render(<AddNotificationModal onClose={() => undefined} />);

    // A new provider starts as email: fill its required fields.
    await user.type(await screen.findByLabelText(/smtp server/i), 'smtp.example.com');
    await user.type(screen.getByLabelText(/from email/i), 'a@example.com');
    await user.type(screen.getByLabelText(/to email/i), 'b@example.com');
    await user.click(screen.getByRole('button', { name: /test configuration/i }));

    await waitFor(() => {
      const body = getBody();
      expect(body).not.toBeNull();
      expect(body).not.toHaveProperty('provider_id');
    });
  });

  it('says a saved secret is kept, and not for a value being entered', async () => {
    const user = userEvent.setup();
    render(<AddNotificationModal provider={provider({})} onClose={() => undefined} />);

    expect(await screen.findByText(/leave it as is to keep it/i)).toBeInTheDocument();

    const token = screen.getByLabelText(/bot token/i);
    await user.clear(token);
    await user.type(token, 'new-token');

    expect(screen.queryByText(/leave it as is to keep it/i)).not.toBeInTheDocument();
  });

  it('replaces the placeholder with what is typed instead of adding to it', async () => {
    const user = userEvent.setup();
    render(<AddNotificationModal provider={provider({})} onClose={() => undefined} />);

    const token = await screen.findByLabelText(/bot token/i);
    await user.click(token);
    await user.keyboard('fresh');

    expect(token).toHaveValue('fresh');
  });

  it('sends an empty saved value back empty, not as the text null', async () => {
    const getBody = captureTestConfig();
    const user = userEvent.setup();
    render(
      <AddNotificationModal
        provider={provider({ provider_type: 'ntfy', config: { server: null, topic: 't', auth_token: PLACEHOLDER } })}
        onClose={() => undefined}
      />,
    );

    await user.click(await screen.findByRole('button', { name: /test configuration/i }));

    await waitFor(() => expect(getBody()).toMatchObject({ config: { server: '' } }));
  });

  it.each([
    ['discord', { webhook_url: PLACEHOLDER }, /webhook url/i],
    ['webhook', { webhook_url: PLACEHOLDER, auth_header: '' }, /webhook url/i],
    ['pushover', { user_key: PLACEHOLDER, app_token: PLACEHOLDER }, /user key/i],
    ['pushover', { user_key: PLACEHOLDER, app_token: PLACEHOLDER }, /app token/i],
    ['callmebot', { phone: '+1', apikey: PLACEHOLDER }, /api key/i],
    ['bark', { device_key: PLACEHOLDER }, /device key/i],
  ] as const)('hides the %s secret as a password field', async (type, config, label) => {
    render(
      <AddNotificationModal
        provider={provider({ provider_type: type, config: { ...config } })}
        onClose={() => undefined}
      />,
    );

    expect(await screen.findByLabelText(label)).toHaveAttribute('type', 'password');
  });
});
