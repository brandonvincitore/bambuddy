import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, screen, waitFor, fireEvent } from '@testing-library/react';
import { QueryClient } from '@tanstack/react-query';
import { makeUsedPlaSpool } from './fixtures/spoolFormSpools';
import { render } from '../utils';
import { SpoolFormModal } from '../../components/SpoolFormModal';
import { validateForm, defaultFormData } from '../../components/spool-form/types';

vi.mock('../../api/client', () => ({
  api: {
    getSettings: vi.fn().mockResolvedValue({}),
    getAuthStatus: vi.fn().mockResolvedValue({ auth_enabled: false }),
    getCloudStatus: vi.fn().mockResolvedValue({ is_authenticated: false }),
    resolveProfileDefault: vi.fn().mockResolvedValue(null),
    getFilamentPresets: vi.fn().mockResolvedValue([]),
    getSpoolCatalog: vi.fn().mockResolvedValue([]),
    getLocations: vi.fn().mockResolvedValue([]),
    getColorCatalog: vi.fn().mockResolvedValue([]),
    getLocalPresets: vi.fn().mockResolvedValue({ filament: [] }),
    getBuiltinFilaments: vi.fn().mockResolvedValue([]),
    getPrinters: vi.fn().mockResolvedValue([]),
    getSpoolUsageHistory: vi.fn().mockResolvedValue([]),
    createSpool: vi.fn().mockResolvedValue({ id: 99 }),
    bulkCreateSpools: vi.fn().mockResolvedValue([
      { id: 100, k_profiles: [] },
      { id: 101, k_profiles: [] },
      { id: 102, k_profiles: [] },
    ]),
    updateSpool: vi.fn().mockResolvedValue({ id: 1 }),
    saveSpoolKProfiles: vi.fn().mockResolvedValue([]),
    // A copy always writes its supplier assignments (#2988), even an empty list.
    setSpoolSuppliers: vi.fn().mockResolvedValue([]),
    getSpoolFilamentPresets: vi.fn().mockResolvedValue([]),
    // 3D Filament Profiles (#2981): the form loads the spool's link, and
    // its lookup section asks whether the user is connected.
    getThreedfpSpoolLink: vi.fn().mockResolvedValue({ filament_id: null }),
    setThreedfpSpoolLink: vi.fn().mockResolvedValue({ filament_id: null }),
    threedfpStatus: vi.fn().mockResolvedValue({ connected: false, email: null }),
    threedfpLookup: vi.fn().mockResolvedValue({ results: [] }),
    threedfpGetFilament: vi.fn(),
    saveSpoolFilamentPresets: vi.fn().mockResolvedValue([]),
    getSpoolmanFilamentPresets: vi.fn().mockResolvedValue([]),
    saveSpoolmanFilamentPresets: vi.fn().mockResolvedValue([]),
  },
}));

const mockShowToast = vi.fn();
vi.mock('../../contexts/ToastContext', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../contexts/ToastContext')>();
  return {
    ...actual,
    useToast: () => ({ showToast: mockShowToast }),
  };
});

const existingSpool = makeUsedPlaSpool({ cost_per_kg: null });

describe('validateForm with quickAdd', () => {
  it.each([
    ['PLA', {}],
    ['PETG', { slicer_filament: '' }],
    ['ABS', { brand: '' }],
    ['TPU', { subtype: '' }],
  ])('accepts %s with optional fields empty in quick-add mode', (material, fields) => {
    const result = validateForm({ ...defaultFormData, ...fields, material }, true);
    expect(result.isValid).toBe(true);
    expect(result.errors).toEqual({});
  });

  it('rejects empty material in quick-add mode', () => {
    const result = validateForm({ ...defaultFormData, material: '' }, true);
    expect(result.isValid).toBe(false);
    expect(result.errors.material).toBeDefined();
  });

  it('requires all fields in full mode (quickAdd=false)', () => {
    const result = validateForm(defaultFormData, false);
    expect(result.isValid).toBe(false);
    expect(result.errors.material).toBeDefined();
    expect(result.errors.slicer_filament).toBeDefined();
    expect(result.errors.brand).toBeDefined();
    expect(result.errors.subtype).toBeDefined();
  });
});

describe('SpoolFormModal quick-add toggle', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  function renderSpoolForm({
    onClose = vi.fn(), ...props
  }: Pick<React.ComponentProps<typeof SpoolFormModal>, 'mode' | 'spool'> & { onClose?: () => void }) {
    render(<SpoolFormModal isOpen currencySymbol="$" onClose={onClose} {...props} />);
  }

  it('hides quick-add toggle in edit mode', async () => {
    renderSpoolForm({ mode: 'edit', spool: existingSpool });

    await waitFor(() => {
      expect(screen.getByText('Edit Spool')).toBeInTheDocument();
    });

    expect(screen.queryByText('Quick Add (Stock)')).not.toBeInTheDocument();
    expect(screen.queryByText('Quantity')).not.toBeInTheDocument();
  });

  it('hides the Printers tab when quick-add is enabled', async () => {
    renderSpoolForm({ mode: 'create' });

    await waitFor(() => {
      expect(screen.getByRole('heading', { name: 'Add Spool' })).toBeInTheDocument();
    });

    expect(screen.getByText('Printers')).toBeInTheDocument();
    expect(screen.queryByText('Quantity')).not.toBeInTheDocument();

    // Toggle quick-add on — the whole row is the switch
    const quickAddToggle = screen.getByRole('switch', { name: /Quick Add/ });
    fireEvent.click(quickAddToggle);

    await waitFor(() => {
      expect(screen.queryByText('Printers')).not.toBeInTheDocument();
    });
  });

  it('toggles quick-add when the label text is clicked', async () => {
    renderSpoolForm({ mode: 'create' });

    const toggle = await screen.findByRole('switch', { name: /Quick Add/ });
    expect(toggle).toHaveAttribute('aria-checked', 'false');

    fireEvent.click(screen.getByText('Quick Add (Stock)'));

    expect(toggle).toHaveAttribute('aria-checked', 'true');
    await waitFor(() => {
      expect(screen.getByText('Quantity')).toBeInTheDocument();
    });
    // Brand and Subtype should be visible (without asterisk = optional)
    await waitFor(() => {
      const brandLabel = screen.getByText('Brand');
      expect(brandLabel).toBeInTheDocument();
      expect(brandLabel.textContent).not.toContain('*');

      const subtypeLabel = screen.getByText('Subtype');
      expect(subtypeLabel).toBeInTheDocument();
      expect(subtypeLabel.textContent).not.toContain('*');
    });
  });

  it('shows quantity in copy mode and bulk-creates the copies', async () => {
    const { api } = await import('../../api/client');
    renderSpoolForm({ mode: 'copy', spool: existingSpool });

    await waitFor(() => {
      expect(screen.getByRole('heading', { name: 'Copy Spool' })).toBeInTheDocument();
    });
    // Copy mode has no Quick Add switch, but does have Quantity (default 1).
    expect(screen.queryByRole('switch', { name: /Quick Add/ })).not.toBeInTheDocument();
    const quantity = screen.getByText('Quantity').parentElement!.querySelector('input') as HTMLInputElement;
    expect(quantity.value).toBe('1');
    expect(screen.getByRole('button', { name: /^Copy Spool$/ })).toBeInTheDocument();

    fireEvent.change(quantity, { target: { value: '3' } });

    // The count is named on the button, never hidden behind the singular title.
    const submit = await screen.findByRole('button', { name: /^Create 3 copies$/ });
    fireEvent.click(submit);

    await waitFor(() => {
      expect(api.bulkCreateSpools).toHaveBeenCalledWith(
        expect.objectContaining({ material: 'PLA', brand: 'Polymaker', weight_used: 0 }),
        3,
      );
    });
    expect(api.createSpool).not.toHaveBeenCalled();
  });

  // Copy existingSpool three times and submit.
  async function submitThreeCopies(onClose: () => void, beforeSubmit?: () => Promise<void>) {
    renderSpoolForm({ mode: 'copy', spool: existingSpool, onClose });
    await beforeSubmit?.();
    const quantity = (await screen.findByText('Quantity')).parentElement!.querySelector('input') as HTMLInputElement;
    fireEvent.change(quantity, { target: { value: '3' } });
    fireEvent.click(await screen.findByRole('button', { name: /^Create 3 copies$/ }));
  }

  // Let the bulk-create success handler run to its end: the failure path stops after
  // refreshing the spool queries, the success path closes the modal right after that
  // refresh. Waiting for the refresh and then a little longer means a missing
  // failure check would have reached onClose by the time the test looks.
  async function settleBulkSave(invalidate: { mock: { calls: unknown[] } }) {
    await waitFor(() => expect(invalidate.mock.calls.length).toBeGreaterThan(0));
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
  }

  it('closes the modal once every copy of a bulk copy is saved', async () => {
    const { api } = await import('../../api/client');
    const onClose = vi.fn();
    await submitThreeCopies(onClose);

    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(api.saveSpoolKProfiles).toHaveBeenCalledTimes(3);
    expect(api.setSpoolSuppliers).toHaveBeenCalledTimes(3);
    expect(mockShowToast).toHaveBeenCalledWith(expect.any(String), 'success');
  });

  it('keeps the modal open when a bulk copy fails to save its profiles', async () => {
    const { api } = await import('../../api/client');
    vi.mocked(api.saveSpoolKProfiles).mockRejectedValueOnce(new Error('boom'));
    const invalidate = vi.spyOn(QueryClient.prototype, 'invalidateQueries');
    const onClose = vi.fn();
    await submitThreeCopies(onClose);

    await settleBulkSave(invalidate);
    expect(mockShowToast).toHaveBeenCalledWith(expect.any(String), 'warning');
    expect(mockShowToast).not.toHaveBeenCalledWith(expect.any(String), 'success');
    expect(onClose).not.toHaveBeenCalled();
  });

  it('keeps the modal open when a bulk copy fails to save its supplier links', async () => {
    const { api } = await import('../../api/client');
    vi.mocked(api.setSpoolSuppliers).mockRejectedValueOnce(new Error('boom'));
    const invalidate = vi.spyOn(QueryClient.prototype, 'invalidateQueries');
    const onClose = vi.fn();
    await submitThreeCopies(onClose);

    await settleBulkSave(invalidate);
    expect(api.setSpoolSuppliers).toHaveBeenCalledTimes(3);
    expect(mockShowToast).toHaveBeenCalledWith(expect.any(String), 'error');
    expect(mockShowToast).not.toHaveBeenCalledWith(expect.any(String), 'success');
    expect(onClose).not.toHaveBeenCalled();
  });

  it('keeps the modal open when a bulk copy fails to save its 3DFP link', async () => {
    const { api } = await import('../../api/client');
    // The spool being copied is linked to 3D Filament Profiles entry 7, so every copy
    // writes that link.
    vi.mocked(api.getThreedfpSpoolLink).mockResolvedValueOnce({ filament_id: 7 } as Awaited<ReturnType<typeof api.getThreedfpSpoolLink>>);
    vi.mocked(api.setThreedfpSpoolLink).mockRejectedValueOnce(new Error('boom'));
    const invalidate = vi.spyOn(QueryClient.prototype, 'invalidateQueries');
    const onClose = vi.fn();
    await submitThreeCopies(onClose, () =>
      waitFor(() => expect(api.getThreedfpSpoolLink).toHaveBeenCalled()),
    );

    await settleBulkSave(invalidate);
    expect(api.setThreedfpSpoolLink).toHaveBeenCalledWith('inventory', 100, 7);
    expect(api.setThreedfpSpoolLink).toHaveBeenCalledTimes(3);
    expect(mockShowToast).toHaveBeenCalledWith(expect.any(String), 'error');
    expect(mockShowToast).not.toHaveBeenCalledWith(expect.any(String), 'success');
    expect(onClose).not.toHaveBeenCalled();
  });

  it('ignores a quantity hidden by turning Quick Add back off', async () => {
    const { api } = await import('../../api/client');
    renderSpoolForm({ mode: 'create', spool: existingSpool });

    const toggle = await screen.findByRole('switch', { name: /Quick Add/ });
    fireEvent.click(toggle);
    const quantity = (await screen.findByText('Quantity')).parentElement!.querySelector('input') as HTMLInputElement;
    fireEvent.change(quantity, { target: { value: '5' } });
    fireEvent.click(toggle);
    expect(screen.queryByText('Quantity')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /^Add Spool$/ }));

    await waitFor(() => {
      expect(api.createSpool).toHaveBeenCalled();
    });
    expect(api.bulkCreateSpools).not.toHaveBeenCalled();
  });
});
