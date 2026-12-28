import { vi } from 'vitest';

export const createConfigureAmsSlotModalApiMock = () => ({
  getCloudSettings: vi.fn(),
  getKProfiles: vi.fn(),
  configureAmsSlot: vi.fn(),
  getCloudSettingDetail: vi.fn(),
  saveSlotPreset: vi.fn(),
  getSettings: vi.fn().mockResolvedValue({}),
  // Queried by the modal for the @BBL short-code matcher. Omitted, it is
  // undefined here, so the query runs with no queryFn and rejects -- a
  // stray render at an unpredictable moment in every one of these tests.
  getSlicerPrinterModels: vi.fn().mockResolvedValue({}),
  updateSettings: vi.fn().mockResolvedValue({}),
  getLocalPresets: vi.fn(),
  getBuiltinFilaments: vi.fn(),
  orcaCloudListProfiles: vi.fn(),
  orcaCloudGetProfile: vi.fn(),
  getColorCatalog: vi.fn(),
  resetAmsSlot: vi.fn(),
  // The fitted nozzle's flow; none reported unless a test sets one.
  getPrinterStatus: vi.fn().mockResolvedValue({}),
  getSlotSpoolDefaults: vi.fn(),
});
