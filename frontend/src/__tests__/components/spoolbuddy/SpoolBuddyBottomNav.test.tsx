/**
 * Tests for SpoolBuddyBottomNav component:
 * - Renders 4 nav items (Dashboard, AMS, Write, Settings)
 * - NavLinks have correct paths
 */

import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { SpoolBuddyBottomNav } from '../../../components/spoolbuddy/SpoolBuddyBottomNav';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (_key: string, fallback: string) => fallback,
    i18n: { language: 'en', changeLanguage: vi.fn() },
  }),
}));

function renderNav() {
  return render(
    <MemoryRouter initialEntries={['/spoolbuddy']}>
      <SpoolBuddyBottomNav />
    </MemoryRouter>
  );
}

describe('SpoolBuddyBottomNav', () => {
  it('renders 4 nav items', () => {
    renderNav();
    expect(screen.getByText('Dashboard')).toBeDefined();
    expect(screen.getByText('AMS')).toBeDefined();
    expect(screen.getByText('Write')).toBeDefined();
    expect(screen.getByText('Settings')).toBeDefined();
  });

  it.each([
    ['Dashboard', '/spoolbuddy'],
    ['AMS', '/spoolbuddy/ams'],
    ['Write', '/spoolbuddy/write-tag'],
    ['Inventory', '/spoolbuddy/inventory'],
    ['Settings', '/spoolbuddy/settings'],
  ])('links %s to %s', (name, href) => {
    renderNav();
    expect(screen.getByRole('link', { name })).toHaveAttribute('href', href);
  });
});
