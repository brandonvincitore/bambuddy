import { useState, useRef, useEffect, useMemo, useId, type KeyboardEvent, type MouseEvent as ReactMouseEvent } from 'react';
import { Search, Loader2, ChevronDown, Cloud, CloudOff, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { FilamentSectionProps, FilamentOption } from './types';
import { KNOWN_VARIANTS, MATERIALS } from './constants';
import { parsePresetName, splitSuggested } from './utils';
import { GroupHeading } from './GroupHeading';
import { PresetSourceBadge } from './PresetPicker';
import { NumberInput } from '../NumberInput';

// The identity fields a slicer preset can auto-fill.
type PresetFilledField = 'material' | 'brand' | 'subtype';
type IdentitySources = Partial<Record<PresetFilledField, 'preset' | 'material'>>;

function matchesPresetProductLine(
  material: string,
  subtype: string,
  preset: ReturnType<typeof parsePresetName>,
): boolean {
  if (!preset.material || !preset.variant) return false;
  const normalize = (value: string) => value.trim().replace(/\s+/g, ' ').toLowerCase();
  return normalize(material) === normalize(`${preset.material} ${preset.variant}`)
    && normalize(subtype) === normalize(preset.variant);
}

export function FilamentSection({
  personal = false,
  children,
  formData,
  updateField,
  cloudAuthenticated,
  loadingCloudPresets,
  presetInputValue,
  setPresetInputValue,
  selectedPresetOption,
  filamentOptions,
  availableBrands,
  availableMaterials,
  suggestedBrands,
  suggestedMaterials,
  splitPresetProductLine = false,
  quickAdd,
  detailsRequired,
  showQuantity,
  quantity,
  onQuantityChange,
  errors,
  nozzleTemps,
  onNozzleTempsChange,
  nozzleTempsError,
}: FilamentSectionProps) {
  const { t } = useTranslation();
  const [presetDropdownOpen, setPresetDropdownOpen] = useState(false);
  // What is typed into the open preset list. Kept apart from presetInputValue,
  // which is the chosen preset's name and is what gets saved: closing the list
  // without picking shows that name again, and search text never becomes the
  // name (#3596).
  const [presetSearch, setPresetSearch] = useState('');
  const [brandDropdownOpen, setBrandDropdownOpen] = useState(false);
  const [subtypeDropdownOpen, setSubtypeDropdownOpen] = useState(false);
  const [materialDropdownOpen, setMaterialDropdownOpen] = useState(false);
  const [brandSearch, setBrandSearch] = useState('');
  const [subtypeSearch, setSubtypeSearch] = useState('');
  const [materialSearch, setMaterialSearch] = useState('');
  const [labelInput, setLabelInput] = useState(String(formData.label_weight));
  const [isLabelFocused, setIsLabelFocused] = useState(false);
  // Preserve saved and user-set fields when picking a preset (#1905). A
  // subtype taken from a chosen product line follows that material selection.
  const [identitySources, setIdentitySources] = useState<IdentitySources>({});
  const presetRef = useRef<HTMLDivElement>(null);
  const brandRef = useRef<HTMLDivElement>(null);
  const subtypeRef = useRef<HTMLDivElement>(null);
  const materialRef = useRef<HTMLDivElement>(null);

  // A linked Spoolman filament supplies its catalog identity.
  const canSplitPresetProductLine = splitPresetProductLine && formData.spoolman_filament_id === null;

  // Close dropdowns on outside click
  useEffect(() => {
    const handleClick = (e: MouseEvent) => {
      if (presetRef.current && !presetRef.current.contains(e.target as Node)) {
        setPresetDropdownOpen(false);
      }
      if (materialRef.current && !materialRef.current.contains(e.target as Node)) {
        setMaterialDropdownOpen(false);
      }
      if (brandRef.current && !brandRef.current.contains(e.target as Node)) {
        setBrandDropdownOpen(false);
      }
      if (subtypeRef.current && !subtypeRef.current.contains(e.target as Node)) {
        setSubtypeDropdownOpen(false);
      }
    };
    document.addEventListener('mousedown', handleClick);
    return () => document.removeEventListener('mousedown', handleClick);
  }, []);

  // Filtered presets based on search
  const filteredPresets = useMemo(() => {
    if (!presetSearch) return filamentOptions;
    const search = presetSearch.toLowerCase();
    return filamentOptions.filter(o =>
      o.displayName.toLowerCase().includes(search) ||
      o.code.toLowerCase().includes(search),
    );
  }, [filamentOptions, presetSearch]);

  // Filtered brands
  const filteredBrands = useMemo(() => {
    if (!brandSearch) return availableBrands;
    const search = brandSearch.toLowerCase();
    const filtered = availableBrands.filter(b => b.toLowerCase().includes(search));
    // Sort: exact match first, then others
    return filtered.sort((a, b) => {
      const aExact = a.toLowerCase() === search;
      const bExact = b.toLowerCase() === search;
      if (aExact && !bExact) return -1;
      if (!aExact && bExact) return 1;
      return a.localeCompare(b);
    });
  }, [availableBrands, brandSearch]);

  const filteredVariants = useMemo(() => {
    if (!subtypeSearch) return KNOWN_VARIANTS;
    const search = subtypeSearch.toLowerCase();
    return KNOWN_VARIANTS.filter(v => v.toLowerCase().includes(search));
  }, [subtypeSearch]);

  const filteredMaterials = useMemo(() => {
    if (!materialSearch) return availableMaterials;
    const search = materialSearch.toLowerCase();
    const filtered = availableMaterials.filter(m => m.toLowerCase().includes(search));
    // Sort: exact match first, then others
    return filtered.sort((a, b) => {
      const aExact = a.toLowerCase() === search;
      const bExact = b.toLowerCase() === search;
      if (aExact && !bExact) return -1;
      if (!aExact && bExact) return 1;
      return a.localeCompare(b);
    });
  }, [materialSearch, availableMaterials]);

  const brandGroups = useMemo(
    () => splitSuggested(filteredBrands, suggestedBrands),
    [filteredBrands, suggestedBrands],
  );

  const materialGroups = useMemo(
    () => splitSuggested(filteredMaterials, suggestedMaterials),
    [filteredMaterials, suggestedMaterials],
  );

  useEffect(() => {
    if (!isLabelFocused) {
      setLabelInput(String(formData.label_weight));
    }
  }, [formData.label_weight, isLabelFocused]);

  // Handle preset selection
  const handlePresetSelect = (option: FilamentOption) => {
    updateField('slicer_filament', option.code);
    setPresetInputValue(option.displayName);
    setPresetDropdownOpen(false);
    setPresetSearch('');

    // Auto-fill material, brand and subtype from the preset name — but only
    // where the value is still empty or was itself put there by the previously
    // selected preset (#1905). Overwriting unconditionally silently rewrote the
    // spool's own manufacturer ("Elegoo" → "Generic") whenever the user was
    // forced to assign a preset, so the spool vanished from where they filed it.
    // Switching between presets still replaces what the earlier one filled in.
    const parsed = parsePresetName(option.name);
    const subtype = formData.subtype && identitySources.subtype !== 'preset' ? formData.subtype : parsed.variant;
    const nextSources: IdentitySources = {};
    if (identitySources.subtype === 'material') nextSources.subtype = 'material';
    const entries: [PresetFilledField, string][] = [
      ['material', parsed.material],
      ['brand', parsed.brand],
      ['subtype', parsed.variant],
    ];
    for (const [field, value] of entries) {
      if (!value) continue;
      if (formData[field] && identitySources[field] !== 'preset') continue;
      updateField(field, value);
      nextSources[field] = 'preset';
    }
    // The catalog can offer the full product line as Material. Split an exact
    // match so the subtype appears once on the new spool.
    if (canSplitPresetProductLine && matchesPresetProductLine(formData.material, subtype, parsed)) {
      updateField('material', parsed.material);
      delete nextSources.material;
      if (nextSources.subtype === 'preset') nextSources.subtype = 'material';
    }
    setIdentitySources(nextSources);
  };

  // A manual edit to an identity field takes it back out of the preset's hands.
  const updateIdentityField = (field: PresetFilledField, value: string) => {
    let splitMaterial: string | undefined;
    if (canSplitPresetProductLine && field !== 'brand' && selectedPresetOption) {
      const parsed = parsePresetName(selectedPresetOption.name);
      const material = field === 'material' ? value : formData.material;
      const subtype = field === 'subtype' ? value : formData.subtype;
      if (matchesPresetProductLine(material, subtype, parsed)) splitMaterial = parsed.material;
    }

    const nextSources = { ...identitySources };
    delete nextSources[field];
    if (splitMaterial) {
      delete nextSources.material;
      if (nextSources.subtype === 'preset') nextSources.subtype = 'material';
    } else if (field === 'material' && value !== formData.material && nextSources.subtype === 'material') {
      // Let the next preset fill the subtype when its original material was replaced.
      nextSources.subtype = 'preset';
    }
    setIdentitySources(nextSources);
    if (splitMaterial && field === 'subtype') updateField('material', splitMaterial);
    updateField(field, field === 'material' ? splitMaterial ?? value : value);
  };

  // The editor keeps focus in the search field. Arrow keys step through
  // the rendered suggestions, including the final "Use custom…" row.
  // SpoolBuddy's separate touchscreen flow retains its existing controls.
  const fieldsId = useId();
  const [highlight, setHighlight] = useState(-1);
  function picker(field: PresetFilledField | 'slicer_filament', open: boolean, setOpen: (open: boolean) => void) {
    const id = fieldsId + '-' + field;
    const error = errors?.[field];
    const optionId = (index: number) => id + '-option-' + index;
    const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
      if (e.target !== e.currentTarget.querySelector('input') || e.nativeEvent.isComposing) return;
      if (e.key === 'Escape' && open) {
        e.preventDefault();
        e.stopPropagation();
        setOpen(false);
        return;
      }
      if (e.key === 'Tab') {
        setOpen(false);
        return;
      }
      const options = e.currentTarget.querySelectorAll<HTMLButtonElement>('[role=option]');
      if (e.key === 'Enter' && open) {
        e.preventDefault();
        options[highlight === -1 && options.length === 1 ? 0 : highlight]?.click();
        return;
      }
      if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
      e.preventDefault();
      if (!open) {
        setOpen(true);
        setHighlight(-1);
        return;
      }
      if (!options.length) return;
      const next = e.key === 'ArrowDown' ? (highlight + 1) % options.length : (highlight <= 0 ? options.length - 1 : highlight - 1);
      setHighlight(next);
      options[next].scrollIntoView({ block: 'nearest' });
    };
    return {
      label: personal ? { htmlFor: id, id: id + '-label' } : {},
      wrapper: personal ? { onKeyDown, onFocusCapture: () => setHighlight(-1), onChangeCapture: () => setHighlight(-1) } : {},
      input: personal ? {
        id, role: 'combobox', autoComplete: 'off', 'aria-autocomplete': 'list' as const, 'aria-expanded': open,
        'aria-required': field === 'material' ? !formData.spoolman_filament_id : detailsRequired,
        'aria-invalid': !!error, 'aria-describedby': error ? id + '-error' : undefined,
        'aria-controls': open ? id + '-menu' : undefined,
        'aria-activedescendant': open && highlight >= 0 ? optionId(highlight) : undefined,
        onClick: () => { if (!open) { setHighlight(-1); setOpen(true); } },
      } : {},
      list: personal ? {
        id: id + '-menu', role: 'listbox', 'aria-labelledby': id + '-label',
        onMouseDown: (e: ReactMouseEvent<HTMLDivElement>) => { if (e.button === 0) e.preventDefault(); },
      } : {},
      option: (index: number, selected: boolean) => personal ? {
        id: optionId(index), role: 'option', tabIndex: -1, 'aria-selected': selected, 'data-highlighted': highlight === index,
      } : {},
      error: personal ? { id: id + '-error' } : {},
    };
  }
  const presetPicker = picker('slicer_filament', presetDropdownOpen, setPresetDropdownOpen);
  const materialPicker = picker('material', materialDropdownOpen, setMaterialDropdownOpen);
  const brandPicker = picker('brand', brandDropdownOpen, setBrandDropdownOpen);
  const subtypePicker = picker('subtype', subtypeDropdownOpen, setSubtypeDropdownOpen);

  const renderBrandOption = (brand: string, index: number) => (
    <button
      key={brand}
      {...brandPicker.option(index, formData.brand === brand)}
      type="button"
      className={`w-full px-3 py-2 text-left text-sm hover:bg-bambu-dark-tertiary ${
        formData.brand === brand ? 'bg-bambu-green/10 text-bambu-green' : 'text-white'
      }`}
      onClick={() => {
        updateIdentityField('brand', brand);
        setBrandDropdownOpen(false);
        setBrandSearch('');
      }}
    >
      {brand}
    </button>
  );

  const renderMaterialOption = (material: string, index: number) => (
    <button
      key={material}
      {...materialPicker.option(index, formData.material === material)}
      type="button"
      className={`w-full px-3 py-2 text-left text-sm hover:bg-bambu-dark-tertiary ${
        formData.material === material ? 'bg-bambu-green/10 text-bambu-green' : 'text-white'
      }`}
      onClick={() => {
        updateIdentityField('material', material);
        setMaterialDropdownOpen(false);
        setMaterialSearch('');
      }}
    >
      {material}
    </button>
  );

  const cloudStatus = (
    <div className="ws-spool-editor-cloud flex items-center gap-2 text-xs text-bambu-gray">
      {loadingCloudPresets ? (
        <><Loader2 className="w-3 h-3 animate-spin" /> {t('inventory.loadingPresets')}</>
      ) : cloudAuthenticated ? (
        <><Cloud className="w-3 h-3 text-bambu-green" /> {t('inventory.cloudConnected')}</>
      ) : (
        <><CloudOff className="w-3 h-3" /> {t('inventory.cloudNotConnected')}</>
      )}
    </div>
  );
  const preset = !quickAdd && (
    <div className="ws-spool-editor-preset">
      <div className={personal ? 'ws-spool-editor-preset-label' : 'contents'}>
        <label {...presetPicker.label} className="block text-sm font-medium text-bambu-gray mb-1">
          {t('inventory.slicerPreset')}{detailsRequired && ' *'}
        </label>
        {personal && cloudStatus}
      </div>
      <div className="relative" ref={presetRef} {...presetPicker.wrapper}>
        <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-bambu-gray/50 pointer-events-none" />
        <input {...presetPicker.input}
          type="text"
          className={`w-full pl-9 ${formData.slicer_filament ? 'pr-9' : 'pr-3'} py-2 bg-bambu-dark border border-bambu-dark-tertiary rounded-lg text-white text-sm placeholder:text-bambu-gray/50 focus:outline-none focus:border-bambu-green`}
          placeholder={t('inventory.searchPresets')}
          value={presetDropdownOpen ? presetSearch : presetInputValue}
          onChange={(e) => {
            setPresetSearch(e.target.value);
            setPresetDropdownOpen(true);
          }}
          onFocus={() => {
            setPresetDropdownOpen(!personal || !errors?.slicer_filament);
            setPresetSearch('');
          }}
        />
        {/* Removing the preset is how a spool goes back to Stock (#3596). */}
        {formData.slicer_filament && (
          <button
            type="button"
            className="absolute right-2 top-1/2 -translate-y-1/2 p-1 text-bambu-gray hover:text-white"
            title={t('inventory.clearPreset')}
            aria-label={t('inventory.clearPreset')}
            onClick={() => {
              updateField('slicer_filament', '');
              setPresetInputValue('');
              setPresetSearch('');
              setPresetDropdownOpen(false);
            }}
          >
            <X className="w-4 h-4" />
          </button>
        )}
        {presetDropdownOpen && (
          <div {...presetPicker.list} className="absolute z-50 w-full mt-1 bg-bambu-dark-secondary border border-bambu-dark-tertiary rounded-lg shadow-lg max-h-64 overflow-y-auto">
            {filteredPresets.length === 0 ? (
              <div className="px-3 py-2 text-sm text-bambu-gray">{t('inventory.noPresetsFound')}</div>
            ) : (
              filteredPresets.map((option, index) => (
                <button
                  key={`${option.code}::${option.name}`}
                  {...presetPicker.option(index, selectedPresetOption?.code === option.code)}
                  type="button"
                  className={`w-full px-3 py-2 text-left text-sm hover:bg-bambu-dark-tertiary flex items-center gap-2 ${
                    selectedPresetOption?.code === option.code
                      ? 'bg-bambu-green/10 text-bambu-green'
                      : 'text-white'
                  }`}
                  onClick={() => handlePresetSelect(option)}
                >
                  {/* Same origin badge as the Printers tab and the
                      Configure AMS Slot modal: the same filament exists as
                      a cloud preset, an imported one and a built-in, and
                      which is picked decides what reaches the printer. */}
                  <span className="flex-1 min-w-0 truncate" title={option.displayName}>
                    {option.displayName}
                  </span>
                  <PresetSourceBadge source={option.source} />
                </button>
              ))
            )}
          </div>
        )}
      </div>
      {selectedPresetOption && (
        <div className="mt-1 text-xs text-bambu-gray">
          {t('inventory.selectedPreset')}: <span className="font-mono text-bambu-green">{selectedPresetOption.code}</span>
        </div>
      )}
      {errors?.slicer_filament && (
        <p {...presetPicker.error} className="mt-1 text-xs text-red-700 dark:text-red-400">{personal ? t('common.required') : errors.slicer_filament}</p>
      )}
    </div>
  );

  return (
    <div className={personal ? 'ws-spool-editor-fields' : 'space-y-4'} data-quick={personal && quickAdd || undefined}>
      {!personal && !quickAdd && cloudStatus}
      {(!personal || detailsRequired) && preset}

      {/* Material */}
      <div className="ws-spool-editor-material">
        <label {...materialPicker.label} className="block text-sm font-medium text-bambu-gray mb-1">
          {t('inventory.material')}{(!personal || !formData.spoolman_filament_id) && ' *'}
        </label>
        <div className="relative" ref={materialRef} {...materialPicker.wrapper}>
          <input {...materialPicker.input}
            type="text"
            className="w-full px-3 py-2 bg-bambu-dark border border-bambu-dark-tertiary rounded-lg text-white text-sm placeholder:text-bambu-gray/50 focus:outline-none focus:border-bambu-green"
            placeholder={t('inventory.selectMaterial')}
            value={materialDropdownOpen ? materialSearch : formData.material}
            onChange={(e) => {
              setMaterialSearch(e.target.value);
              setMaterialDropdownOpen(true);
            }}
            onFocus={() => {
              setMaterialDropdownOpen(!personal || !errors?.material);
              setMaterialSearch('');
            }}
          />
          <ChevronDown className="absolute right-3 top-1/2 -translate-y-1/2 w-4 h-4 text-bambu-gray/50 pointer-events-none" />
          {materialDropdownOpen && (
            <div {...materialPicker.list} className="absolute z-50 w-full mt-1 bg-bambu-dark-secondary border border-bambu-dark-tertiary rounded-lg shadow-lg max-h-48 overflow-y-auto">
              {filteredMaterials.length === 0 ? (
                <div className="px-3 py-2 text-sm text-bambu-gray">{t('inventory.noResults')}</div>
              ) : (
                <>
                  {materialGroups.top.length > 0 && (
                    <>
                      <GroupHeading label={t('inventory.suggestedOptions')} />
                      {materialGroups.top.map(renderMaterialOption)}
                    </>
                  )}
                  {materialGroups.rest.length > 0 && (
                    <>
                      {materialGroups.top.length > 0 && <GroupHeading label={t('inventory.allOptions')} />}
                      {materialGroups.rest.map((value, index) => renderMaterialOption(value, index + materialGroups.top.length))}
                    </>
                  )}
                </>
              )}
              {/* Allow custom material */}
              {materialSearch && !filteredMaterials.includes(materialSearch) && (
                <button
                  type="button"
                  {...materialPicker.option(filteredMaterials.length, false)}
                  className="w-full px-3 py-2 text-left text-sm hover:bg-bambu-dark-tertiary text-bambu-green border-t border-bambu-dark-tertiary"
                  onClick={() => {
                    updateIdentityField('material', materialSearch);
                    setMaterialDropdownOpen(false);
                    setMaterialSearch('');
                  }}
                >
                  {t('inventory.useCustomMaterial', { material: materialSearch })}
                </button>
              )}
            </div>
          )}
        </div>
        {errors?.material && (
          <p {...materialPicker.error} className="mt-1 text-xs text-red-700 dark:text-red-400">{personal ? t('common.required') : errors.material}</p>
        )}
        {personal && quickAdd && !formData.spoolman_filament_id && (
          <div className="ws-spool-editor-materials" role="group" aria-label={t('inventory.material')}>
            {MATERIALS.slice(0, 4).map(material => (
              <button type="button" key={material} aria-pressed={formData.material === material}
                onClick={() => {
                  updateIdentityField('material', material);
                  setMaterialDropdownOpen(false);
                  setMaterialSearch('');
                }}>
                {material}
              </button>
            ))}
          </div>
        )}
      </div>

      {/* Brand (dropdown with search) */}
      <div>
        <label {...brandPicker.label} className="block text-sm font-medium text-bambu-gray mb-1">
          {t('inventory.brand')}{detailsRequired && ' *'}
        </label>
          <div className="relative" ref={brandRef} {...brandPicker.wrapper}>
            <input {...brandPicker.input}
              type="text"
              className="w-full px-3 py-2 bg-bambu-dark border border-bambu-dark-tertiary rounded-lg text-white text-sm placeholder:text-bambu-gray/50 focus:outline-none focus:border-bambu-green"
              placeholder={t('inventory.searchBrand')}
              value={brandDropdownOpen ? brandSearch : formData.brand}
              onChange={(e) => {
                setBrandSearch(e.target.value);
                setBrandDropdownOpen(true);
              }}
              onFocus={() => {
                setBrandDropdownOpen(!personal || !errors?.brand);
                setBrandSearch('');
              }}
            />
            <ChevronDown className="absolute right-3 top-1/2 -translate-y-1/2 w-4 h-4 text-bambu-gray/50 pointer-events-none" />
            {brandDropdownOpen && (
              <div {...brandPicker.list} className="absolute z-50 w-full mt-1 bg-bambu-dark-secondary border border-bambu-dark-tertiary rounded-lg shadow-lg max-h-48 overflow-y-auto">
                {filteredBrands.length === 0 ? (
                  <div className="px-3 py-2 text-sm text-bambu-gray">{t('inventory.noResults')}</div>
                ) : (
                  <>
                    {brandGroups.top.length > 0 && (
                      <>
                        <GroupHeading label={t('inventory.suggestedOptions')} />
                        {brandGroups.top.map(renderBrandOption)}
                      </>
                    )}
                    {brandGroups.rest.length > 0 && (
                      <>
                        {brandGroups.top.length > 0 && <GroupHeading label={t('inventory.allOptions')} />}
                        {brandGroups.rest.map((value, index) => renderBrandOption(value, index + brandGroups.top.length))}
                      </>
                    )}
                  </>
                )}
                {/* Allow custom brand */}
                {brandSearch && !filteredBrands.includes(brandSearch) && (
                  <button
                    type="button"
                    {...brandPicker.option(filteredBrands.length, false)}
                    className="w-full px-3 py-2 text-left text-sm hover:bg-bambu-dark-tertiary text-bambu-green border-t border-bambu-dark-tertiary"
                    onClick={() => {
                      updateIdentityField('brand', brandSearch);
                      setBrandDropdownOpen(false);
                      setBrandSearch('');
                    }}
                  >
                    {t('inventory.useCustomBrand', { brand: brandSearch })}
                  </button>
                )}
              </div>
            )}
          </div>
          {errors?.brand && (
            <p {...brandPicker.error} className="mt-1 text-xs text-red-700 dark:text-red-400">{personal ? t('common.required') : errors.brand}</p>
          )}
      </div>

      {/* Variant / Subtype */}
      <div>
        <label {...subtypePicker.label} className="block text-sm font-medium text-bambu-gray mb-1">
          {t('inventory.subtype')}{detailsRequired && ' *'}
        </label>
          <div className="relative" ref={subtypeRef} {...subtypePicker.wrapper}>
            <input {...subtypePicker.input}
              type="text"
              value={subtypeDropdownOpen ? subtypeSearch : formData.subtype}
              onChange={(e) => {
                setSubtypeSearch(e.target.value);
                setSubtypeDropdownOpen(true);
              }}
              onFocus={() => {
                setSubtypeDropdownOpen(!personal || !errors?.subtype);
                setSubtypeSearch('');
              }}
              placeholder="Basic, Matte, Silk..."
              className="w-full px-3 py-2 bg-bambu-dark border border-bambu-dark-tertiary rounded-lg text-white text-sm placeholder:text-bambu-gray/50 focus:outline-none focus:border-bambu-green"
            />
            <ChevronDown className="absolute right-3 top-1/2 -translate-y-1/2 w-4 h-4 text-bambu-gray/50 pointer-events-none" />
            {subtypeDropdownOpen && (
              <div {...subtypePicker.list} className="absolute z-50 w-full mt-1 bg-bambu-dark-secondary border border-bambu-dark-tertiary rounded-lg shadow-lg max-h-48 overflow-y-auto">
                {filteredVariants.length === 0 ? (
                  <div className="px-3 py-2 text-sm text-bambu-gray">{t('inventory.noResults')}</div>
                ) : (
                  filteredVariants.map((variant, index) => (
                    <button
                      key={variant}
                      {...subtypePicker.option(index, formData.subtype === variant)}
                      type="button"
                      className={`w-full px-3 py-2 text-left text-sm hover:bg-bambu-dark-tertiary ${
                        formData.subtype === variant ? 'bg-bambu-green/10 text-bambu-green' : 'text-white'
                      }`}
                      onClick={() => {
                        updateIdentityField('subtype', variant);
                        setSubtypeDropdownOpen(false);
                        setSubtypeSearch('');
                      }}
                    >
                      {variant}
                    </button>
                  ))
                )}
                {subtypeSearch && !KNOWN_VARIANTS.some(v => v.toLowerCase() === subtypeSearch.toLowerCase().trim()) && (
                  <button
                    type="button"
                    {...subtypePicker.option(filteredVariants.length, false)}
                    className="w-full px-3 py-2 text-left text-sm hover:bg-bambu-dark-tertiary text-bambu-green border-t border-bambu-dark-tertiary"
                    onClick={() => {
                      updateIdentityField('subtype', subtypeSearch);
                      setSubtypeDropdownOpen(false);
                      setSubtypeSearch('');
                    }}
                  >
                    {t('inventory.useCustomBrand', { brand: subtypeSearch })}
                  </button>
                )}
              </div>
            )}
          </div>
          {errors?.subtype && (
            <p {...subtypePicker.error} className="mt-1 text-xs text-red-700 dark:text-red-400">{personal ? t('common.required') : errors.subtype}</p>
          )}
      </div>

      {/* Label Weight */}
      <div className="ws-spool-editor-weight">
        <label htmlFor={personal ? fieldsId + '-labelWeight' : undefined} className="block text-sm font-medium text-bambu-gray mb-1">{t('inventory.labelWeight')}</label>
        <div className="relative">
          <input id={personal ? fieldsId + '-labelWeight' : undefined} inputMode={personal ? 'numeric' : undefined}
            type="number"
            className="w-full px-3 py-2 pr-7 bg-bambu-dark border border-bambu-dark-tertiary rounded-lg text-white text-sm focus:outline-none focus:border-bambu-green"
            value={labelInput}
            min={0}
            onFocus={() => setIsLabelFocused(true)}
            onChange={(e) => setLabelInput(e.target.value)}
            onBlur={() => {
              setIsLabelFocused(false);
              const raw = labelInput.trim();
              const next = Number(raw);
              if (!raw || !Number.isFinite(next) || next < 0) {
                setLabelInput(String(formData.label_weight));
                return;
              }
              const rounded = Math.round(next);
              updateField('label_weight', rounded);
              setLabelInput(String(rounded));
            }}
          />
          <span className="absolute right-2 top-1/2 -translate-y-1/2 text-xs text-bambu-gray">g</span>
        </div>
      </div>

      {children}
      {personal && !detailsRequired && preset}

      {/* Nozzle temperature range (#3769). Optional; filled in from the chosen
          preset ("from preset") and saved only once the user has typed in it or
          picked that preset. Not offered in Quick Add, which has no preset, nor
          in Spoolman mode, where the temperature is one value on the filament
          that this dialog does not edit (the modal passes no range there). */}
      {!quickAdd && nozzleTemps && onNozzleTempsChange && (
        <div className="ws-spool-editor-nozzle">
          <label className="block text-sm font-medium text-bambu-gray mb-1" htmlFor="spool-nozzle-temp-min">
            <span className="flex items-center gap-2">
              {t('inventory.nozzleTemp')}
              {nozzleTemps.source === 'preset' && (
                <span className="text-xs font-normal text-bambu-green">{t('inventory.nozzleTempFromPreset')}</span>
              )}
            </span>
          </label>
          <div className="flex items-center gap-2">
            <div className="relative flex-1">
              <input
                id="spool-nozzle-temp-min"
                type="number"
                inputMode="numeric"
                aria-label={personal ? t('inventory.nozzleTemp') + ' · ' + t('inventory.nozzleTempMin') : t('inventory.nozzleTempMin')}
                aria-invalid={!!nozzleTempsError}
                aria-describedby={personal ? fieldsId + '-nozzle-help' : undefined}
                className="w-full px-3 py-2 pr-8 bg-bambu-dark border border-bambu-dark-tertiary rounded-lg text-white text-sm placeholder:text-bambu-gray/50 focus:outline-none focus:border-bambu-green"
                placeholder={t('inventory.nozzleTempMin')}
                value={nozzleTemps.min}
                min={1}
                max={500}
                step={1}
                onChange={(e) => onNozzleTempsChange(e.target.value, nozzleTemps.max)}
              />
              <span className="absolute right-3 top-1/2 -translate-y-1/2 text-xs text-bambu-gray pointer-events-none">°C</span>
            </div>
            <span className="text-bambu-gray" aria-hidden="true">–</span>
            <div className="relative flex-1">
              <input
                id="spool-nozzle-temp-max"
                type="number"
                inputMode="numeric"
                aria-label={personal ? t('inventory.nozzleTemp') + ' · ' + t('inventory.nozzleTempMax') : t('inventory.nozzleTempMax')}
                aria-invalid={!!nozzleTempsError}
                aria-describedby={personal ? fieldsId + '-nozzle-help' : undefined}
                className="w-full px-3 py-2 pr-8 bg-bambu-dark border border-bambu-dark-tertiary rounded-lg text-white text-sm placeholder:text-bambu-gray/50 focus:outline-none focus:border-bambu-green"
                placeholder={t('inventory.nozzleTempMax')}
                value={nozzleTemps.max}
                min={1}
                max={500}
                step={1}
                onChange={(e) => onNozzleTempsChange(nozzleTemps.min, e.target.value)}
              />
              <span className="absolute right-3 top-1/2 -translate-y-1/2 text-xs text-bambu-gray pointer-events-none">°C</span>
            </div>
          </div>
          {nozzleTempsError ? (
            <p id={personal ? fieldsId + '-nozzle-help' : undefined} className="text-xs text-red-400 mt-1" role="alert">{nozzleTempsError === 'nozzleTempIncomplete' ? t('inventory.nozzleTempIncomplete') : t('inventory.nozzleTempInvalid')}</p>
          ) : (
            <p id={personal ? fieldsId + '-nozzle-help' : undefined} className="text-xs text-bambu-gray mt-1">{t('inventory.nozzleTempHelp')}</p>
          )}
        </div>
      )}

      {/* Quantity — quick-add mode and copy mode */}
      {showQuantity && (
        <div className="ws-spool-editor-quantity">
          <label htmlFor={personal ? fieldsId + '-quantity' : undefined} className="block text-sm font-medium text-bambu-gray mb-1">{t('inventory.quantity')}</label>
          <NumberInput id={personal ? fieldsId + '-quantity' : undefined} inputMode={personal ? 'numeric' : undefined}
            className="w-full px-3 py-2 bg-bambu-dark border border-bambu-dark-tertiary rounded-lg text-white text-sm focus:outline-none focus:border-bambu-green"
            value={quantity}
            min={1}
            max={100}
            onChange={onQuantityChange}
            fallback={1}
          />
        </div>
      )}

    </div>
  );
}
