/**
 * Tests for ColorCatalogProvider — the provider that fetches the backend color
 * catalog once per session and pushes it into the module-level store used by
 * getColorName / resolveSpoolColorName. See #857.
 */

import { describe, it, expect, beforeEach } from 'vitest';
import { render, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { http, HttpResponse } from 'msw';
import { server } from '../mocks/server';
import { ColorCatalogProvider } from '../../contexts/ColorCatalogContext';
import { AuthProvider } from '../../contexts/AuthContext';
import { getColorName, __resetColorCatalogForTests } from '../../utils/colors';

function renderCatalog() {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false, retryDelay: 0, gcTime: 0 },
    },
  });

  const result = render(
    <QueryClientProvider client={queryClient}>
      <AuthProvider>
        <ColorCatalogProvider>
          <div data-testid="child">ok</div>
        </ColorCatalogProvider>
      </AuthProvider>
    </QueryClientProvider>
  );

  return { ...result, queryClient };
}

describe('ColorCatalogProvider', () => {
  beforeEach(() => {
    __resetColorCatalogForTests();
    // Default auth handler: auth disabled so the provider's query is allowed
    // to fire immediately without requiring a login.
    server.use(
      http.get('/api/v1/auth/status', () =>
        HttpResponse.json({ auth_enabled: false, requires_setup: false })
      )
    );
  });

  it('populates the runtime catalog from /inventory/colors/map', async () => {
    server.use(
      http.get('/api/v1/inventory/colors/map', () =>
        HttpResponse.json({
          colors: {
            f5b6cd: 'Cherry Pink',
            de4343: 'Scarlet Red',
            '8344b0': 'Purple',
          },
        })
      )
    );

    renderCatalog();

    await waitFor(() => {
      // Regression for #857: before the fix, F5B6CD resolved to 'Scarlet Red'
      // via the suffix fallback. After the fix, it resolves from the catalog.
      expect(getColorName('f5b6cd')).toBe('Cherry Pink');
    });
    expect(getColorName('de4343')).toBe('Scarlet Red');
    expect(getColorName('8344b0')).toBe('Purple');
  });

  it('carries the Bambu colours through for nearest naming (#3279)', async () => {
    server.use(
      http.get('/api/v1/inventory/colors/map', () =>
        HttpResponse.json({
          colors: {},
          by_material: {},
          bambu: [
            { hex: '5b6579', name: 'Blue Grey', material: 'PLA Basic' },
            { hex: 'ff9016', name: 'Pumpkin Orange', material: 'PLA Basic' },
            { hex: 'ff911a', name: 'Translucent Orange', material: 'PETG Translucent' },
          ],
          preset_materials: { GFG01: 'PETG Translucent' },
        })
      )
    );

    renderCatalog();

    await waitFor(() => {
      expect(getColorName('5A657BFF')).toBe('Blue Grey');
    });
    expect(getColorName('FF9017', '', 'GFG01')).toBe('Translucent Orange');
  });

  it('carries the material-qualified names through to getColorName (#2875)', async () => {
    server.use(
      http.get('/api/v1/inventory/colors/map', () =>
        HttpResponse.json({
          colors: { ffffff: 'Jade White' },
          by_material: { 'pla matte|ffffff': 'Ivory White' },
        })
      )
    );

    renderCatalog();

    await waitFor(() => {
      expect(getColorName('ffffff', 'PLA Matte')).toBe('Ivory White');
    });
    expect(getColorName('ffffff')).toBe('Jade White');
  });

  it('accepts a response with no by_material at all', async () => {
    // An older backend, or a catalog with nothing ambiguous in it.
    server.use(
      http.get('/api/v1/inventory/colors/map', () =>
        HttpResponse.json({ colors: { ffffff: 'Jade White' } })
      )
    );

    renderCatalog();

    await waitFor(() => {
      expect(getColorName('ffffff', 'PLA Matte')).toBe('Jade White');
    });
  });

  it('still renders children even when the catalog fetch fails', async () => {
    server.use(
      http.get('/api/v1/inventory/colors/map', () =>
        HttpResponse.json({ detail: 'kaboom' }, { status: 500 })
      )
    );

    const { getByTestId, queryClient } = renderCatalog();
    await waitFor(() =>
      expect(queryClient.getQueryState(['color-catalog-map'])?.status).toBe('error'),
    );

    // The provider must not block rendering on a failed fetch — if it did,
    // the whole app would white-screen whenever the backend /colors/map route
    // 500'd. The catalog is load-bearing for cosmetics, not correctness.
    expect(getByTestId('child').textContent).toBe('ok');
  });

  it('falls back to HSL-bucket name when catalog miss', async () => {
    server.use(
      http.get('/api/v1/inventory/colors/map', () =>
        HttpResponse.json({ colors: { f5b6cd: 'Cherry Pink' } })
      )
    );

    renderCatalog();

    // Wait for the provider to load the catalog at least once.
    await waitFor(() => {
      expect(getColorName('f5b6cd')).toBe('Cherry Pink');
    });

    // A hex that isn't in the (limited) catalog must fall through to HSL so
    // unknown colors still get *some* name rather than the raw hex code.
    expect(getColorName('123456')).toBe('Blue');
  });
});
