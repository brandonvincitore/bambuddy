import { useMemo } from 'react';
import { api, type ColorCatalogEntry, type LocalPreset, type SlicerSetting } from '../../api/client';
import { MATERIALS } from './constants';
import { extractBrandsFromPresets, pairedOptions, parsePresetName, withCurrentValue } from './utils';

const disconnected = { connected: false, presets: [] };

export async function loadCloudFilamentPresets() {
  // A failed status or preset request for one cloud leaves the other usable.
  const [bambu, orca] = await Promise.allSettled([
    (async () => {
      const status = await api.getCloudStatus();
      if (!status.is_authenticated) return disconnected;
      return { connected: true, presets: await api.getFilamentPresets() };
    })(),
    (async () => {
      const status = await api.orcaCloudStatus();
      if (!status.connected) return disconnected;
      const profiles = await api.orcaCloudListProfiles();
      return { connected: true, presets: profiles.filament };
    })(),
  ]);

  return {
    bambu: bambu.status === 'fulfilled' ? bambu.value : disconnected,
    orca: orca.status === 'fulfilled' ? orca.value : disconnected,
  };
}

export function useSpoolBrandMaterialOptions(
  cloudPresets: SlicerSetting[],
  localPresets: LocalPreset[],
  colorCatalog: Pick<ColorCatalogEntry, 'manufacturer' | 'material'>[],
  brand: string,
  material: string,
) {
  const baseAvailableBrands = useMemo(() => {
    const presetBrands = extractBrandsFromPresets(cloudPresets, localPresets);
    const catalogBrands = colorCatalog
      .map(entry => entry.manufacturer?.trim())
      .filter((value): value is string => !!value);
    return Array.from(new Set([...presetBrands, ...catalogBrands])).sort((a, b) => a.localeCompare(b));
  }, [cloudPresets, localPresets, colorCatalog]);

  const baseAvailableMaterials = useMemo(() => {
    const catalogMaterials = colorCatalog
      .map(entry => entry.material?.trim())
      .filter((value): value is string => !!value);
    return Array.from(new Set([...MATERIALS, ...catalogMaterials])).sort((a, b) => a.localeCompare(b));
  }, [colorCatalog]);

  const { brandToMaterials, materialToBrands } = useMemo(() => {
    const brandToMaterials = new Map<string, Set<string>>();
    const materialToBrands = new Map<string, Set<string>>();

    const addPair = (pairBrand?: string, pairMaterial?: string | null) => {
      if (!pairBrand || !pairMaterial) return;
      const brandKey = pairBrand.toLowerCase();
      const materialKey = pairMaterial.toLowerCase();
      if (!brandToMaterials.has(brandKey)) brandToMaterials.set(brandKey, new Set());
      brandToMaterials.get(brandKey)!.add(materialKey);
      if (!materialToBrands.has(materialKey)) materialToBrands.set(materialKey, new Set());
      materialToBrands.get(materialKey)!.add(brandKey);
    };

    for (const entry of colorCatalog) {
      addPair(entry.manufacturer?.trim(), entry.material?.trim());
    }
    for (const preset of cloudPresets) {
      const parsed = parsePresetName(preset.name);
      addPair(parsed.brand, parsed.material);
    }
    for (const preset of localPresets) {
      const parsed = parsePresetName(preset.name);
      addPair(preset.filament_vendor?.trim() || parsed.brand, parsed.material);
    }

    return { brandToMaterials, materialToBrands };
  }, [cloudPresets, localPresets, colorCatalog]);

  // Keep custom values selectable and use the known pairs to rank the full lists (#1905).
  const availableBrands = useMemo(() => withCurrentValue(baseAvailableBrands, brand), [baseAvailableBrands, brand]);
  const availableMaterials = useMemo(
    () => withCurrentValue(baseAvailableMaterials, material),
    [baseAvailableMaterials, material],
  );
  const suggestedBrands = useMemo(
    () => pairedOptions(availableBrands, material, materialToBrands),
    [availableBrands, material, materialToBrands],
  );
  const suggestedMaterials = useMemo(
    () => pairedOptions(availableMaterials, brand, brandToMaterials),
    [availableMaterials, brand, brandToMaterials],
  );

  return { availableBrands, availableMaterials, suggestedBrands, suggestedMaterials };
}
