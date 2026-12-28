/**
 * Tests for the ContextMenu component.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { render } from '../utils';
import { ContextMenu } from '../../components/ContextMenu';

describe('ContextMenu', () => {
  const mockOnClose = vi.fn();

  const menuItems = [
    { label: 'Edit', onClick: vi.fn() },
    { label: 'Delete', onClick: vi.fn(), danger: true },
    { label: 'Download', onClick: vi.fn() },
  ];

  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe('rendering', () => {
    it('renders menu items and dividers at the requested position', () => {
      const items = [menuItems[0], { label: 'Divider', onClick: vi.fn(), divider: true }, ...menuItems.slice(1)];
      const { container } = render(
        <ContextMenu
          x={100}
          y={100}
          items={items}
          onClose={mockOnClose}
        />
      );

      const menu = screen.getByRole('button', { name: 'Edit' }).closest('[data-context-menu]');
      expect(menu).toHaveStyle({ left: '100px', top: '100px' });
      expect(screen.getByRole('button', { name: 'Delete' })).toHaveClass('text-red-700');
      expect(screen.getByText('Download')).toBeInTheDocument();
      expect(container.querySelector('[data-context-menu] > .border-t')).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Divider' })).not.toBeInTheDocument();
    });
  });

  describe('interactions', () => {
    it('calls the item action and closes the menu', async () => {
      const user = userEvent.setup();
      render(
        <ContextMenu
          x={100}
          y={100}
          items={menuItems}
          onClose={mockOnClose}
        />
      );

      await user.click(screen.getByText('Edit'));

      expect(menuItems[0].onClick).toHaveBeenCalled();
      expect(mockOnClose).toHaveBeenCalled();
    });
  });
});
