import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { http, HttpResponse } from 'msw';
import type { AMSUnit, AMSTray } from '../../api/client';
import { AmsClimate } from '../../components/workspace/AmsClimate';
import { useClimatePreferences } from '../../components/workspace/useClimate';
import { server } from '../mocks/server';

const canRead = vi.hoisted(() => vi.fn());
vi.mock('../../contexts/AuthContext', () => ({ useAuth: () => ({ hasPermission: canRead }) }));

const tray = { id: 0, tray_type: 'PETG', tray_sub_brands: 'PETG Basic', tag_uid: '1234567890ABCDEF' } as AMSTray;
const key = 'workspace:test';
const cycleKey = 'workspace:ams-cycle:1:128';

function Unit({ update }: { update?: Partial<AMSUnit> }) {
  const unit = { id: 128, temp: 23.5, humidity: 28, dry_time: 0, dry_status: 0, ...update } as AMSUnit;
  const preferences = useClimatePreferences(key);
  return <AmsClimate printerId={1} unit={unit} name="AMS HT" slots={[{ id: 128, label: 'HT-A', tray }]}
    preferences={preferences} />;
}

function mount(update?: Partial<AMSUnit>, rising = false) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  const requests = vi.fn();
  server.use(
    http.get('/api/v1/settings/ui-preferences', () => HttpResponse.json({ ams_temp_good: 28 })),
    http.get('/api/v1/ams-history/1/128', ({ request }) => {
      const hours = Number(new URL(request.url).searchParams.get('hours'));
      requests(hours);
      const data = Array.from({ length: 72 }, (_, i) => ({
        recorded_at: new Date(Date.now() - (71 - i) * 300000 - 20000).toISOString(),
        temperature: 23.5, humidity: rising && i < 20 ? 21 : 28,
      }));
      return HttpResponse.json({ data });
    }),
  );
  const view = (props?: Partial<AMSUnit>) => <QueryClientProvider client={client}><Unit update={props} /></QueryClientProvider>;
  const result = render(view(update));
  return { requests, update: (props: Partial<AMSUnit>) => result.rerender(view(props)) };
}

describe('Workspace AMS readings', () => {
  beforeEach(() => {
    HTMLDialogElement.prototype.showModal = function () { this.open = true; };
    HTMLDialogElement.prototype.close = function () { this.open = false; };
    localStorage.removeItem(key + ':storage-limits');
    localStorage.removeItem(cycleKey);
    canRead.mockReturnValue(true);
  });

  it('loads a small trend first and explains the material, duration and chart on demand', async () => {
    const { requests } = mount();
    await waitFor(() => expect(requests).toHaveBeenCalledWith(6));
    expect(requests).not.toHaveBeenCalledWith(168);
    const rh = screen.getByRole('button', { name: /Humidity · 28% · Outside target/ });
    expect(rh).toHaveAttribute('data-tone', 'watch');
    fireEvent.click(rh);
    const sheet = within(screen.getByRole('dialog', { name: 'AMS HT · HT-A' }));
    expect(sheet.getByText('<20%')).toBeVisible();
    expect(sheet.getByRole('link')).toHaveTextContent('PETG Basic');
    expect(sheet.getByRole('link')).toHaveAttribute('href', expect.stringContaining('PETG_Basic'));
    expect(await sheet.findByTitle(/Outside this target for at least 5h/)).toBeVisible();
    expect(requests).toHaveBeenCalledWith(168);
    fireEvent.click(sheet.getByRole('button', { name: '7d' }));
    expect(sheet.getByRole('button', { name: '7d' })).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(sheet.getByRole('button', { name: /Temperature/ }));
    expect(sheet.getByText('Within target')).toBeVisible();
    expect(sheet.getByText('≤28°C')).toBeVisible();
  });

  it('warns on a sustained rise and clears both assessments when drying and cooling', async () => {
    const { update } = mount(undefined, true);
    fireEvent.click(await screen.findByRole('button', { name: /Rising quickly/ }));
    expect(await screen.findByText('+7% in 6h')).toBeVisible();
    update({ dry_status: 2, temp: 60 });
    expect(screen.getByText(/Alerts paused/)).toBeVisible();
    expect(screen.queryByText(/lid seal/)).toBeNull();
    update({ temp: 38 });
    expect(screen.getByText(/Alerts paused/)).toBeVisible();
    expect(screen.getByRole('button', { name: /Temperature · 38°C/ })).toHaveAttribute('data-tone', 'neutral');
    update({ temp: 38, dry_status: 5 });
    expect(screen.getByRole('button', { name: /Temperature · 38°C/ })).toHaveAttribute('data-tone', 'high');
  });

  it('keeps live readings without permission to read history and saves stricter targets locally', () => {
    canRead.mockReturnValue(false);
    const { requests } = mount();
    fireEvent.click(screen.getByRole('button', { name: /Temperature · 23.5/ }));
    expect(screen.getByText(/live readings only/)).toBeVisible();
    fireEvent.click(screen.getByText('Storage targets & details'));
    const input = screen.getByRole('spinbutton', { name: /Temperature/ });
    fireEvent.change(input, { target: { value: '22' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(screen.getByText('Outside target')).toBeVisible();
    expect(screen.getByText('≤22°C')).toBeVisible();
    expect(localStorage.setItem).toHaveBeenCalledWith(key + ':storage-limits', expect.stringContaining('"temperature":22'));
    fireEvent.change(input, { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(screen.getByText('Within target')).toBeVisible();
    expect(requests).not.toHaveBeenCalled();
  });
});
