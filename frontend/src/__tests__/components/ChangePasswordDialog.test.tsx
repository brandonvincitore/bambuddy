import { afterEach, describe, expect, it, vi } from 'vitest';
import userEvent from '@testing-library/user-event';
import { api } from '../../api/client';
import { ChangePasswordDialog } from '../../components/ChangePasswordDialog';
import { fireEvent, render, screen, waitFor } from '../utils';

describe('Account and Settings password form', () => {
  afterEach(() => { vi.restoreAllMocks(); });

  it('explains the server requirements before submitting, then waits for a matching confirmation', async () => {
    const change = vi.spyOn(api, 'changePassword').mockResolvedValue({ message: 'Updated' });
    const close = vi.fn();
    const user = userEvent.setup();
    render(<ChangePasswordDialog username="operator" onClose={close} />);
    const current = screen.getByLabelText('Current Password');
    const next = screen.getByLabelText('New Password');
    const confirmation = screen.getByLabelText('Confirm New Password');
    const save = screen.getByRole('button', { name: 'Change Password' });
    expect(next).toHaveAccessibleDescription(/at least 8 characters/i);
    fireEvent.change(current, { target: { value: 'example' } });
    for (const value of ['Aa1!bc', 'abcdefg1', 'Abcdefg1']) {
      fireEvent.change(next, { target: { value } });
      fireEvent.change(confirmation, { target: { value } });
      expect(save).toBeDisabled();
      fireEvent.submit(save.closest('form')!);
    }
    expect(next).toHaveAccessibleDescription(/special character/i);
    expect(change).not.toHaveBeenCalled();
    fireEvent.change(next, { target: { value: 'Abcdefg1!' } });
    expect(confirmation).toHaveAccessibleDescription('Passwords do not match');
    expect(save).toBeDisabled();
    fireEvent.change(confirmation, { target: { value: 'Abcdefg1!' } });
    await user.click(save);
    await waitFor(() => expect(close).toHaveBeenCalledOnce());
    expect(change).toHaveBeenCalledExactlyOnceWith('example', 'Abcdefg1!');
  });

  it('can dismiss a draft from inside a field without sending anything', async () => {
    const change = vi.spyOn(api, 'changePassword').mockRejectedValue(new Error('unexpected'));
    const user = userEvent.setup();
    const close = vi.fn();
    render(<ChangePasswordDialog username="operator" onClose={close} />);
    expect(screen.getByRole('dialog', { name: 'Change Password' })).toHaveFocus();
    await user.click(screen.getByLabelText('New Password'));
    await user.keyboard('{Escape}');
    expect(close).toHaveBeenCalledOnce();
    expect(change).not.toHaveBeenCalled();
  });
});
