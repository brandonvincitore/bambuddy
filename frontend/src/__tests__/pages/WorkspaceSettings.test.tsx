import { afterEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { Link, Outlet, Route, Routes } from 'react-router-dom';
import { http, HttpResponse } from 'msw';
import { render } from '../utils';
import { server } from '../mocks/server';
import { SettingsPage } from '../../pages/SettingsPage';

function setup() {
  const setStyle = vi.fn();
  server.use(
    http.get('/api/v1/settings/', () => HttpResponse.json({
      auto_archive: true, currency: 'USD', default_filament_cost: 25, capture_finish_photo: true,
    })),
    http.get('/api/v1/printers/', () => HttpResponse.json([])),
  );
  const view = render(
    <Routes>
      <Route element={<>
        <Link to="/?section=appearance">Find appearance</Link>
        <Outlet context={{ active: true, style: 'focus', setStyle }} />
      </>}>
        <Route index element={<SettingsPage />} />
      </Route>
    </Routes>,
  );
  return { ...view, setStyle };
}

describe('Personal settings', () => {
  afterEach(() => { window.history.replaceState({}, '', '/'); });

  it('surfaces appearance locally without expanding server settings or hiding the sponsor link', async () => {
    const view = setup();
    const pick = await screen.findByRole('button', { name: 'Studio' });
    fireEvent.click(pick);
    expect(view.setStyle).toHaveBeenCalledWith('studio');
    const theme = within(screen.getByRole('group', { name: 'Theme' }));
    fireEvent.click(theme.getByRole('button', { name: 'Light' }));
    expect(theme.getByRole('button', { name: 'Light' })).toHaveAttribute('aria-pressed', 'true');
    expect(view.container.querySelectorAll('details.ws-settings-group[open]')).toHaveLength(0);
    expect(screen.getByRole('link', { name: /View supporters/i })).toBeVisible();
  });

  it('jumps to the local style separately from the advanced appearance group', async () => {
    window.history.replaceState({}, '', '/?section=workspace');
    setup();
    expect(await screen.findByRole('button', { name: 'Focus' })).toHaveFocus();
    expect(document.querySelector('#card-appearance')).not.toHaveAttribute('open');
  });

  it('allows keyboard search to open a closed group, preserving the field on recollapse', async () => {
    setup();
    const input = await screen.findByRole('combobox', { name: /Search settings/ });
    fireEvent.change(input, { target: { value: 'filament cost' } });
    fireEvent.keyDown(input, { key: 'ArrowDown' });
    const result = screen.getByRole('option', { name: /Cost Tracking/ });
    expect(result).toHaveAttribute('aria-selected', 'true');
    fireEvent.keyDown(input, { key: 'Enter' });
    const group = document.querySelector<HTMLDetailsElement>('#card-cost')!;
    await waitFor(() => expect(group).toHaveAttribute('open'));
    const control = group.querySelector('input')!;
    expect(group.querySelector('summary')).toHaveFocus();
    fireEvent.click(group.querySelector('summary')!);
    expect(group.open).toBe(false);
    expect(group.querySelector('input')).toBe(control);
    expect(input).toHaveValue('');
  });

  it('opens the requested settings after loading when arriving from the finder', async () => {
    window.history.replaceState({}, '', '/?section=appearance');
    setup();
    await waitFor(() => expect(document.querySelector('#card-appearance')).toHaveAttribute('open'));
    expect(document.querySelector('#card-data')).not.toHaveAttribute('open');
    fireEvent.click(document.querySelector('#card-appearance summary')!);
    expect(document.querySelector('#card-appearance')).not.toHaveAttribute('open');
    fireEvent.click(screen.getByRole('link', { name: 'Find appearance' }));
    await waitFor(() => expect(document.querySelector('#card-appearance')).toHaveAttribute('open'));
  });
});
