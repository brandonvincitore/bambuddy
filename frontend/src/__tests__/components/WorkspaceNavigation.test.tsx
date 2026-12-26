import { afterEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, screen, within } from '@testing-library/react';
import { Route, Routes } from 'react-router-dom';
import { http, HttpResponse } from 'msw';
import { Layout } from '../../components/Layout';
import { getAuthToken, setAuthToken } from '../../api/client';
import { SIDEBAR_HIDDEN_SYSTEM_ITEMS_KEY, SIDEBAR_ORDER_KEY } from '../../utils/sidebarLayout';
import { server } from '../mocks/server';
import { render } from '../utils';

async function workspace(width = 1440, path = '/') {
  window.history.replaceState({}, '', path);
  const matchMedia = window.matchMedia;
  vi.spyOn(window, 'matchMedia').mockImplementation(query => {
    const max = query.match(/max-width:\s*([\d.]+)px/);
    return { ...matchMedia(query), matches: !!max && width <= Number(max[1]) };
  });
  render(<Routes><Route element={<Layout />}><Route path="*" element={<div />} /></Route></Routes>);
  const more = await screen.findByRole('button', { name: 'More' }, { timeout: 3000 });
  const main = within(screen.getByRole('navigation', { name: 'Home' }));
  return { main, more, open: () => {
    fireEvent.click(more);
    return within(screen.getByRole('dialog', { name: 'More' }));
  } };
}

function internalLinks(menu: ReturnType<typeof within>) {
  return menu.getAllByRole('link').map(link => link.getAttribute('href')).filter(url => url?.startsWith('/')).sort();
}

describe('Workspace navigation', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.mocked(localStorage.getItem).mockReset();
    window.history.replaceState({}, '', '/');
  });

  it('keeps desktop destinations and grouped tabs out of More even below the fleet breakpoint', async () => {
    const { main, open } = await workspace(1100, '/projects/42');
    expect(main.getByRole('link', { name: 'Library' })).toHaveAttribute('aria-current', 'page');
    expect(main.getByRole('button', { name: 'Find a page' })).toBeVisible();
    expect(internalLinks(main)).toEqual(['/', '/files', '/inventory', '/maintenance', '/queue', '/settings', '/stats']);
    const drawer = open();
    expect(internalLinks(drawer)).toEqual(['/profiles', '/system']);
    expect(drawer.queryByRole('button', { name: 'Find a page' })).toBeNull();
  });

  it('puts only the missing destinations and search in More on the bottom bar', async () => {
    const { main, more, open } = await workspace(1099);
    expect(internalLinks(main)).toEqual(['/', '/files', '/inventory', '/queue']);
    const drawer = open();
    expect(drawer.getByRole('button', { name: 'Find a page' })).toBeVisible();
    expect(drawer.getByRole('link', { name: 'Insights' })).toHaveAttribute('href', '/stats');
    expect(internalLinks(drawer)).toEqual(['/maintenance', '/profiles', '/settings', '/stats', '/system']);
    fireEvent.click(drawer.getByRole('link', { name: 'Maintenance' }));
    expect(window.location.pathname).toBe('/maintenance');
    expect(screen.queryByRole('dialog', { name: 'More' })).toBeNull();
    expect(more).toHaveAttribute('aria-current', 'page');
  });

  it('opens Cameras with C and returns focus through the two Escape levels', async () => {
    server.use(
      http.get('/api/v1/queue/', () => HttpResponse.json([{ printer_id: 1 }])),
      http.get('/api/v1/printers/:id/status', () => HttpResponse.json({ awaiting_plate_clear: true })),
    );
    const { main, more } = await workspace();
    expect(await main.findByRole('link', { name: 'Home', description: 'Plate Clear Required' })).toBeVisible();
    fireEvent.keyDown(document, { key: 'c' });
    const drawer = within(screen.getByRole('dialog', { name: 'More' }));
    const cameras = drawer.getByRole('button', { name: 'Cameras' });
    expect(cameras).toHaveAttribute('aria-expanded', 'true');
    const picker = within(drawer.getByRole('region', { name: 'Cameras' }));
    fireEvent.keyDown(await picker.findByRole('button', { name: 'Test Printer' }), { key: 'Escape' });
    expect(cameras).toHaveFocus();
    fireEvent.keyDown(cameras, { key: 'Escape' });
    expect(more).toHaveFocus();
  });

  it('deduplicates stored links and respects hidden pages with a grouped fallback', async () => {
    vi.mocked(localStorage.getItem).mockImplementation(key => {
      if (key === SIDEBAR_ORDER_KEY) return JSON.stringify(['ext-1', 'ext-1', 'profiles', 'profiles']);
      if (key === SIDEBAR_HIDDEN_SYSTEM_ITEMS_KEY) return JSON.stringify(['files', 'maintenance']);
      return null;
    });
    server.use(http.get('/api/v1/external-links/', () => HttpResponse.json([
      { id: 1, name: 'Orders', url: 'https://orders.example', icon: 'Package', open_in_new_tab: true, badge_count: 7 },
    ])));
    const { main, open } = await workspace(390);
    expect(main.getByRole('link', { name: 'Library' })).toHaveAttribute('href', '/archives');
    const drawer = open();
    expect(await drawer.findByRole('link', { name: /Orders/ })).toHaveAttribute('target', '_blank');
    expect(drawer.getByText('7')).toBeVisible();
    expect(internalLinks(drawer)).toEqual(['/profiles', '/settings', '/stats', '/system']);
  });

  it('keeps allowed Notifications and Finance accessible without granting Settings or Statistics', async () => {
    const prior = getAuthToken();
    setAuthToken('test-token');
    server.use(
      http.get('/api/v1/auth/status', () => HttpResponse.json({ auth_enabled: true, requires_setup: false })),
      http.get('/api/v1/auth/me', () => HttpResponse.json({
        id: 2, username: 'operator', is_active: true, is_admin: false, groups: [],
        permissions: ['printers:read', 'notifications:user_email', 'cost_centers:read_own'],
      })),
      http.get('/api/v1/auth/advanced-auth/status', () => HttpResponse.json({ advanced_auth_enabled: true })),
      http.get('/api/v1/settings/ui-flags', () => HttpResponse.json({ billing_enabled: true, user_notifications_enabled: true })),
    );
    try {
      const { open } = await workspace(390, '/finance');
      const drawer = open();
      expect(await drawer.findByRole('link', { name: 'Insights' })).toHaveAttribute('href', '/finance');
      expect(await drawer.findByRole('link', { name: 'Notifications' })).toBeVisible();
      expect(internalLinks(drawer)).toEqual(['/finance', '/notifications']);
      expect(drawer.queryByRole('button', { name: 'Cameras' })).toBeNull();
    } finally {
      setAuthToken(prior);
    }
  });
});
