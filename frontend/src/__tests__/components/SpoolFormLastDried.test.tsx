/**
 * The "Last dried" field in the spool form (#2863).
 *
 * An AMS drying run stamps the date in the background, so the form must only
 * send it when the user changed it — otherwise saving an unrelated edit would
 * put back the date the form loaded with.
 */

import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, waitFor, fireEvent } from '@testing-library/react';
import { makeQuickAddedSpool } from './fixtures/spoolFormSpools';
import { render } from '../utils';
import { SpoolFormModal } from '../../components/SpoolFormModal';

vi.mock('../../api/client', async () => {
  const { createQuickAddedSpoolFormMock } = await import('./fixtures/spoolFormMocks');
  return createQuickAddedSpoolFormMock();
});

const mockShowToast = vi.fn();
vi.mock('../../contexts/ToastContext', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../contexts/ToastContext')>();
  return {
    ...actual,
    useToast: () => ({ showToast: mockShowToast }),
  };
});

import { api } from '../../api/client';

const driedSpool = makeQuickAddedSpool({
  last_dried_at: '2026-09-01T12:00:00',
  last_dried_temp: 55,
  last_dried_hours: 8,
});

async function openAdditional(mode: 'edit' | 'copy' | 'create' = 'edit') {
  render(
    <SpoolFormModal
      isOpen={true}
      onClose={vi.fn()}
      spool={mode === 'create' ? undefined : driedSpool}
      mode={mode}
      currencySymbol="$"
    />,
  );
  await waitFor(() => expect(screen.getAllByRole('heading').length).toBeGreaterThan(0));
  fireEvent.click(screen.getByRole('button', { name: /Color & Cost/ }));
}

describe('SpoolFormModal last dried (#2863)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('loads the stored date into the field', async () => {
    await openAdditional();
    const input = await screen.findByLabelText('Last dried');
    const expected = new Date('2026-09-01T12:00:00Z');
    const pad = (n: number) => String(n).padStart(2, '0');
    expect(input).toHaveValue(
      `${expected.getFullYear()}-${pad(expected.getMonth() + 1)}-${pad(expected.getDate())}T${pad(expected.getHours())}:${pad(expected.getMinutes())}`,
    );
  });

  it('does not send the date when it was not changed', async () => {
    await openAdditional();
    await screen.findByLabelText('Last dried');
    fireEvent.click(screen.getByRole('button', { name: /save/i }));

    await waitFor(() => expect(api.updateSpool).toHaveBeenCalled());
    const payload = vi.mocked(api.updateSpool).mock.calls[0][1] as Record<string, unknown>;
    expect(payload).not.toHaveProperty('last_dried_at');
  });

  it('sends the time "Now" sets, as UTC', async () => {
    await openAdditional();
    await screen.findByLabelText('Last dried');
    const before = Date.now();
    fireEvent.click(screen.getByRole('button', { name: 'Now' }));
    fireEvent.click(screen.getByRole('button', { name: /save/i }));

    await waitFor(() => expect(api.updateSpool).toHaveBeenCalled());
    const payload = vi.mocked(api.updateSpool).mock.calls[0][1] as Record<string, unknown>;
    const sent = new Date(payload.last_dried_at as string).getTime();
    expect(payload.last_dried_at as string).toMatch(/Z$/);
    // datetime-local has minute precision.
    expect(Math.abs(sent - before)).toBeLessThan(61_000);
  });

  it('sends null when the field is cleared', async () => {
    await openAdditional();
    const input = await screen.findByLabelText('Last dried');
    fireEvent.change(input, { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: /save/i }));

    await waitFor(() => expect(api.updateSpool).toHaveBeenCalled());
    const payload = vi.mocked(api.updateSpool).mock.calls[0][1] as Record<string, unknown>;
    expect(payload.last_dried_at).toBeNull();
  });

  it('is not offered when copying a spool', async () => {
    await openAdditional('copy');
    await screen.findByText('Note');
    expect(screen.queryByLabelText('Last dried')).not.toBeInTheDocument();
  });
});
