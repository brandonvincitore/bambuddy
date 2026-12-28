import { vi } from 'vitest';

export const createSliceModalApiMock = () => ({
  getSlicerPresets: vi.fn(),
  sliceLibraryFile: vi.fn(),
  sliceArchive: vi.fn(),
  getSliceJob: vi.fn(),
  getLibraryFilePlates: vi.fn(),
  getArchivePlates: vi.fn(),
  getLibraryFileFilamentRequirements: vi.fn(),
  getArchiveFilamentRequirements: vi.fn(),
  getSettings: vi.fn().mockResolvedValue({}),
  updateSettings: vi.fn().mockResolvedValue({}),
  listSlicerPipelines: vi.fn(),
  createSlicerPipeline: vi.fn(),
  getSlicerPrinterModels: vi.fn(),
  getSlicerPresetValues: vi.fn(),
  getSlicerLoadedSpools: vi.fn(),
});
