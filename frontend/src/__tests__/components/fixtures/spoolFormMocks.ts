import { vi } from 'vitest';
import { genericAsaPreset, quickAddColors } from './spoolFormSpools';

class ApiError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

const createCommonApi = () => ({
  getSettings: vi.fn().mockResolvedValue({}),
  getAuthStatus: vi.fn().mockResolvedValue({ auth_enabled: false }),
  getCloudStatus: vi.fn().mockResolvedValue({ is_authenticated: false }),
  getFilamentPresets: vi.fn().mockResolvedValue([]),
  getSpoolCatalog: vi.fn().mockResolvedValue([]),
  getLocations: vi.fn().mockResolvedValue([]),
  getLocalPresets: vi.fn().mockResolvedValue({ filament: [] }),
  getPrinters: vi.fn().mockResolvedValue([]),
  getSpoolUsageHistory: vi.fn().mockResolvedValue([]),
  createSpool: vi.fn().mockResolvedValue({ id: 99 }),
  saveSpoolKProfiles: vi.fn().mockResolvedValue([]),
  getSpoolFilamentPresets: vi.fn().mockResolvedValue([]),
  getThreedfpSpoolLink: vi.fn().mockResolvedValue({ filament_id: null }),
  setThreedfpSpoolLink: vi.fn().mockResolvedValue({ filament_id: null }),
  threedfpStatus: vi.fn().mockResolvedValue({ connected: false, email: null }),
  threedfpLookup: vi.fn().mockResolvedValue({ results: [] }),
  threedfpGetFilament: vi.fn(),
  saveSpoolFilamentPresets: vi.fn().mockResolvedValue([]),
  getSpoolmanFilamentPresets: vi.fn().mockResolvedValue([]),
  saveSpoolmanFilamentPresets: vi.fn().mockResolvedValue([]),
  getSpoolmanInventoryFilaments: vi.fn().mockResolvedValue([]),
  getAssignments: vi.fn().mockResolvedValue([]),
  unassignSpool: vi.fn().mockResolvedValue({}),
});

export const createSpoolFormMock = () => ({
  api: {
    ...createCommonApi(),
    getColorCatalog: vi.fn().mockResolvedValue([]),
    getBuiltinFilaments: vi.fn().mockResolvedValue([]),
    getSpoolmanSpoolUsageHistory: vi.fn().mockResolvedValue([]),
    createSpoolmanInventorySpool: vi.fn().mockResolvedValue({ id: 88 }),
    updateSpool: vi.fn().mockResolvedValue({ id: 1 }),
    saveSpoolmanKProfiles: vi.fn().mockResolvedValue([]),
    updateSpoolmanInventorySpool: vi.fn().mockResolvedValue({ id: 42 }),
    bulkCreateSpoolmanInventorySpools: vi.fn().mockResolvedValue({
      created: [{ id: 1, material: 'PLA' }],
      requested_count: 1,
      failed_count: 0,
    }),
    getSpools: vi.fn().mockResolvedValue([]),
    linkTagToSpool: vi.fn().mockResolvedValue({ id: 73 }),
    getSpoolmanSlotAssignments: vi.fn().mockResolvedValue([]),
    unassignSpoolmanSlot: vi.fn().mockResolvedValue({}),
    // Suppliers (#2988) — the SupplierSection inside the form loads these.
    getSuppliers: vi.fn().mockResolvedValue([]),
    createSupplier: vi.fn().mockResolvedValue({ id: 1, name: 'S' }),
    setSpoolSuppliers: vi.fn().mockResolvedValue([]),
    setSpoolmanSpoolSuppliers: vi.fn().mockResolvedValue([]),
  },
  ApiError,
});

export const createQuickAddedSpoolFormMock = () => ({
  api: {
    ...createCommonApi(),
    orcaCloudStatus: vi.fn().mockResolvedValue({ connected: false }),
    orcaCloudListProfiles: vi.fn().mockResolvedValue({ filament: [] }),
    // Elegoo is only known for PLA here — the pairing that used to hide it
    // from the brand list as soon as ASA was selected.
    getColorCatalog: vi.fn().mockResolvedValue(quickAddColors),
    getBuiltinFilaments: vi.fn().mockResolvedValue([genericAsaPreset]),
    getPrinterStatus: vi.fn().mockResolvedValue(null),
    updateSpool: vi.fn().mockResolvedValue({ id: 7 }),
  },
  ApiError,
});
