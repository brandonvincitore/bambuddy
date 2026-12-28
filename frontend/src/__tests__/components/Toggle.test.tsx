import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Toggle } from '../../components/Toggle';

describe('Toggle', () => {
  it.each([
    { checked: false, ariaChecked: 'false', background: 'bg-bambu-dark-tertiary', nextChecked: true },
    { checked: true, ariaChecked: 'true', background: 'bg-bambu-green', nextChecked: false },
  ])('renders and toggles checked=$checked', async ({ checked, ariaChecked, background, nextChecked }) => {
    const user = userEvent.setup();
    const handleChange = vi.fn();
    render(<Toggle checked={checked} onChange={handleChange} />);

    const toggle = screen.getByRole('switch');
    expect(toggle).toHaveAttribute('aria-checked', ariaChecked);
    expect(toggle).toHaveClass(background);
    await user.click(toggle);
    expect(handleChange).toHaveBeenCalledExactlyOnceWith(nextChecked);
  });

  it('does not call onChange when disabled', async () => {
    const user = userEvent.setup();
    const handleChange = vi.fn();

    render(<Toggle checked={false} onChange={handleChange} disabled />);

    const toggle = screen.getByRole('switch');
    expect(toggle).toBeDisabled();
    expect(toggle).toHaveClass('cursor-not-allowed', 'opacity-50');
    await user.click(toggle);

    expect(handleChange).not.toHaveBeenCalled();
  });

  it('stops event propagation on click', async () => {
    const user = userEvent.setup();
    const handleParentClick = vi.fn();
    const handleChange = vi.fn();

    render(
      <div onClick={handleParentClick}>
        <Toggle checked={false} onChange={handleChange} />
      </div>
    );

    await user.click(screen.getByRole('switch'));

    expect(handleChange).toHaveBeenCalled();
    expect(handleParentClick).not.toHaveBeenCalled();
  });
});
