import { useEffect, useState, type ReactNode } from 'react';
import { WorkspaceDialog } from './WorkspaceDialog';
import { thermalChoices, ThermalLayout, type ThermalChoice, type ThermalMode } from './thermalLayout';
import type { WorkspaceStyle } from './useWorkspaceStyle';
import { useTranslation } from 'react-i18next';
import { closestCenter, DndContext, KeyboardSensor, PointerSensor, useSensor, useSensors } from '@dnd-kit/core';
import { arrayMove, rectSortingStrategy, SortableContext, sortableKeyboardCoordinates, useSortable } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { ArrowDown, ArrowUp, Box, ChevronDown, ChevronUp, Disc3, Eye, EyeOff, Fan,
  GripVertical, Layers, ListOrdered, Maximize2, Minimize2, RotateCcw, Thermometer, Undo2, Video } from 'lucide-react';

const desktop = ['print', 'camera', 'prepared', 'thermal', 'filament', 'temperatures', 'cooling', 'queue'] as const;
type Id = typeof desktop[number];
const panelIcons = { print: Box, camera: Video, prepared: Layers, filament: Disc3, temperatures: Thermometer, cooling: Fan, thermal: Thermometer, queue: ListOrdered };
type Panel = { title: string; body: ReactNode; decoration?: ReactNode; headerAction?: ReactNode; summary?: ReactNode; thermal?: ThermalMode };
const isReading = (id: Id) => id === 'temperatures' || id === 'cooling';
interface Layout {
  order: Id[];
  hidden: Id[];
  wide: Id[];
  collapsed: Id[];
  reordered?: boolean;
  separateCamera?: boolean;
  thermalLayout?: ThermalChoice;
}

function defaults(mobile: boolean): Layout {
  return {
    order: mobile ? ['print', 'prepared', 'camera', 'temperatures', 'filament', 'cooling', 'queue'] : [...desktop],
    hidden: mobile ? ['queue'] : [], wide: mobile ? [] : ['prepared'], collapsed: [],
  };
}

function readLayout(key: string, mobile: boolean): Layout {
  const fallback = defaults(mobile);
  try {
    const saved: Layout = JSON.parse(localStorage.getItem(key) ?? 'null');
    if (saved && [saved.order, saved.hidden, saved.wide, saved.collapsed].every(
      list => Array.isArray(list) && list.every(id => fallback.order.includes(id)) && new Set(list).size === list.length,
    ) && !saved.hidden.includes('print')) {
      // Insert the optional handoff without resetting existing layouts, even
      // those saved before the combined temperature/fan panel was available.
      if (!saved.order.includes('prepared')) {
        const after = mobile ? 'print' : 'camera';
        saved.order.splice(saved.order.indexOf(after) + 1, 0, 'prepared');
        if (!mobile) saved.wide.push('prepared');
      }
      // Keep the individual panels' positions and preferences when switching
      // layouts. Never reveal a reading hidden in a pre-combination layout.
      if (!mobile && !saved.order.includes('thermal')) {
        const standard = saved.order.join() === desktop.filter(id => id !== 'thermal').join();
        saved.order.splice(standard ? desktop.indexOf('thermal') : saved.order.findIndex(isReading), 0, 'thermal');
        if (saved.hidden.some(isReading) || saved.collapsed.some(isReading)) saved.thermalLayout = 'separate';
      }
      if (saved.thermalLayout !== undefined && !thermalChoices.includes(saved.thermalLayout)) delete saved.thermalLayout;
      if (saved.order.length === fallback.order.length) return saved;
    }
  } catch { /* Unreadable browser preferences are optional. */ }
  return fallback;
}

function SortablePanel({ id, panel, wide, collapsed, configure, toggle }: {
  id: Id; panel: Panel; wide: boolean; collapsed: boolean; configure: () => void; toggle: () => void;
}) {
  const { t } = useTranslation();
  const Icon = panelIcons[id];
  const { setNodeRef, setActivatorNodeRef, listeners, attributes, transform, transition, isDragging } = useSortable({ id });
  return <section ref={setNodeRef} aria-label={panel.title}
    className={`ws-panel ws-${id} ${wide ? 'ws-wide' : ''} ${collapsed ? 'ws-collapsed' : ''}`}
    data-dragging={isDragging || undefined} data-thermal={panel.thermal}
    style={{ transform: CSS.Translate.toString(transform), transition, zIndex: isDragging ? 2 : undefined }}>
    {!collapsed && panel.decoration}
    <header>
      <button className="ws-panel-title" aria-expanded={!collapsed} onClick={toggle}
        aria-label={panel.title} title={panel.thermal && !collapsed ? t('common.collapse') : undefined}>
        {(!panel.thermal || collapsed) && <><Icon className="ws-module-icon" aria-hidden />{panel.title}</>}
        <ChevronDown className="ws-disclosure" aria-hidden />
      </button>
      {!collapsed && panel.headerAction}
      {collapsed && panel.summary && <span className="ws-summary">{panel.summary}</span>}
      <button ref={setActivatorNodeRef} {...attributes} {...listeners} className="ws-drag"
        onClick={configure} aria-haspopup="dialog" aria-label={t('workspace.options', { name: panel.title })}
        title={t('workspace.move', { name: panel.title })}><GripVertical /></button>
    </header>
    {!collapsed && panel.body}
  </section>;
}

interface GridProps {
  panels: Record<Exclude<Id, 'thermal'>, Panel | null>;
  compactThermal: ReactNode;
  supportsDiagram: boolean;
  workspaceStyle?: WorkspaceStyle;
  printing?: boolean;
  customizing: boolean;
  close: () => void;
  preferences: ReactNode;
  footer: ReactNode;
}

export function WorkspaceGrid({ preferenceKey, ...props }: GridProps & { preferenceKey: string }) {
  const [mobile, setMobile] = useState(() => window.matchMedia('(max-width: 760px)').matches);
  useEffect(() => {
    const query = window.matchMedia('(max-width: 760px)');
    const update = () => setMobile(query.matches);
    query.addEventListener('change', update);
    return () => query.removeEventListener('change', update);
  }, []);
  const storageKey = preferenceKey + (mobile ? ':mobile' : ':desktop');
  return <Grid key={storageKey} storageKey={storageKey} mobile={mobile} {...props} />;
}

function Grid({ storageKey, mobile, printing, panels: modules, compactThermal, supportsDiagram, workspaceStyle, customizing, close, preferences, footer }: GridProps & {
  storageKey: string; mobile: boolean;
}) {
  const { t } = useTranslation();
  const [layout, setLayout] = useState(() => readLayout(storageKey, mobile));
  const [previous, setPrevious] = useState<Layout | null>(null);
  const [options, setOptions] = useState<Id | null>(null);
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
    // Tapping the handle (Enter) opens its controls. Space starts a keyboard move.
    useSensor(KeyboardSensor, {
      coordinateGetter: sortableKeyboardCoordinates,
      keyboardCodes: { start: ['Space'], end: ['Space', 'Enter', 'Tab'], cancel: ['Escape'] },
    }));
  const automatic = workspaceStyle === 'studio' && supportsDiagram ? 'diagram' : 'readouts';
  // Keep an explicit H2D choice when switching to another printer and back.
  const choice = layout.thermalLayout === 'diagram' && !supportsDiagram ? 'auto' : layout.thermalLayout ?? 'auto';
  const mode = choice === 'auto' ? automatic : choice;
  const compact = mode === 'diagram' || mode === 'readouts';
  const { temperatures, cooling } = modules;
  const thermal: Panel | null = !mobile && mode !== 'separate' && temperatures && cooling ? {
    title: t('workspace.thermal'), thermal: mode,
    summary: <>{temperatures.summary} &nbsp; / &nbsp; {cooling.summary}</>,
    body: <ThermalLayout.Provider value={mode}>
      {compact ? compactThermal : <div className="ws-readings">
        <div role="group" aria-label={temperatures.title}>
          {mode !== 'gauges' && <div className="ws-reading-heading" aria-hidden>
            <Thermometer />{mode === 'side' && <>{temperatures.title}<small>{t('queue.timeline.window.hours', { count: 1 })}</small></>}
          </div>}
          {temperatures.body}
        </div>
        <div role="group" aria-label={cooling.title}>
          {mode !== 'gauges' && <div className="ws-reading-heading" aria-hidden>
            <Fan />{mode === 'side' && cooling.title}
          </div>}
          {cooling.body}
        </div>
      </div>}
    </ThermalLayout.Provider>,
  } : null;
  const panels = { ...modules, thermal };
  // Project a print layout without overwriting a saved idle layout. Users
  // who have arranged panels themselves keep their order during a print.
  const combine = !!(printing && panels.camera && !layout.separateCamera &&
    !layout.hidden.includes('camera') && !layout.collapsed.includes('camera') && !layout.collapsed.includes('print'));
  const telemetry = combine && !thermal && panels.cooling && !layout.hidden.some(isReading);
  let order = layout.order;
  const standardOrder = (mobile || !layout.reordered) && order.join() === defaults(mobile).order.join();
  if (standardOrder) {
    if (thermal && compact) {
      // Filament gets the wider column. A manual move back to the original
      // order must still stick, even if it happens to match the old default.
      order = arrayMove(order, order.indexOf('thermal'), order.indexOf('filament'));
    } else if (telemetry) {
      order = [...order.filter(id => id === 'print' || id === 'camera' || id === 'thermal'),
        'cooling', 'temperatures', 'prepared', 'filament', 'queue'];
    }
  }
  const available = order.filter(id => panels[id] && !(combine && id === 'camera') && !(thermal && isReading(id)));
  const livePrint = combine && panels.print && { ...panels.print,
    body: <div className="ws-print-live">{panels.camera!.body}{panels.print.body}</div> };
  // If a printer goes offline while its panel settings are open, the old
  // dialog must not come back on reconnect or block the main Customize sheet.
  const optionsAvailable = options != null && available.includes(options);
  useEffect(() => {
    if (options && !optionsAvailable) setOptions(null);
  }, [options, optionsAvailable]);
  const visible = available.filter(id => !layout.hidden.includes(id));
  const controls = options ? visible : available;
  // A hidden or unavailable module can leave its partner alone. Give that
  // partner the full row without changing the user's saved size or tab order.
  const paired = new Set<Id>();
  const resizable = (id: Id) => (id !== 'thermal' || compact) && !(combine && id === 'print')
    && (!mobile || id === 'camera' || id === 'temperatures' || (combine && id === 'cooling'));
  const canPair = (id: Id) => resizable(id) && !layout.collapsed.includes(id) && !layout.wide.includes(id);
  for (let i = 0; i + 1 < visible.length; i++) {
    // Keep these neighbors together even if the idle camera is unavailable.
    if (standardOrder && visible[i + 1] === 'filament' && visible[i + 2] === 'thermal'
      && canPair('filament') && canPair('thermal')) continue;
    if (canPair(visible[i]) && canPair(visible[i + 1])) {
      paired.add(visible[i]);
      paired.add(visible[++i]);
    }
  }
  const save = (next: Layout, undo = false) => {
    setPrevious(undo ? null : layout);
    setLayout(next);
    try { localStorage.setItem(storageKey, JSON.stringify(next)); } catch { /* Keep session layout. */ }
  };
  const move = (from: Id, to: Id) => save({
    ...layout, reordered: true, order: arrayMove(order, order.indexOf(from), order.indexOf(to)),
  });
  const toggle = (key: 'hidden' | 'wide' | 'collapsed', id: Id) => {
    const list = layout[key];
    save({ ...layout, [key]: list.includes(id) ? list.filter(item => item !== id) : [...list, id] });
  };
  const dismiss = () => { setOptions(null); close(); };
  return <>
    <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={({ active, over }) => {
      if (over && active.id !== over.id) move(active.id as Id, over.id as Id);
    }}>
      <SortableContext items={visible} strategy={rectSortingStrategy}>
        <div className="ws-grid" data-combined={combine || undefined}>
          {visible.map(id => <SortablePanel key={id} id={id} panel={id === 'print' && livePrint ? livePrint : panels[id]!}
            wide={!paired.has(id)} collapsed={layout.collapsed.includes(id)}
            toggle={() => toggle('collapsed', id)} configure={() => setOptions(id)} />)}
        </div>
      </SortableContext>
    </DndContext>
    {((customizing && !options) || optionsAvailable) && <WorkspaceDialog className="ws-custom-dialog"
      title={options ? panels[options]!.title : t('workspace.customize')} close={dismiss}>
      {!options && <>
        {preferences}
        <div className="ws-config-label">
          <span>{t(mobile ? 'workspace.phoneLayout' : 'workspace.desktopLayout')}</span>
          {previous && <button onClick={() => save(previous, true)}><Undo2 />{t('workspace.undo')}</button>}
        </div>
      </>}
      {panels.camera && (!options || options === 'print' || options === 'camera') && <label className="ws-config ws-camera-choice">
        <span>{t('workspace.cameraInPrint')}</span>
        <input type="checkbox" checked={!layout.separateCamera && !layout.hidden.includes('camera') && !layout.collapsed.includes('camera')}
          onChange={e => {
            const merge = e.target.checked;
            save({ ...layout, separateCamera: !merge,
              hidden: merge ? layout.hidden.filter(id => id !== 'camera') : layout.hidden,
              collapsed: merge ? layout.collapsed.filter(id => id !== 'camera') : layout.collapsed });
            if (options === 'camera' && merge) dismiss();
          }} />
      </label>}
      {!mobile && (!options || options === 'thermal' || isReading(options)) &&
        <label className="ws-config ws-thermal-choice">
          <span>{t('workspace.thermal')}</span>
          <select value={choice} onChange={e => {
            const thermalLayout = e.target.value as ThermalChoice;
            save({ ...layout, thermalLayout });
            if (options && (thermalLayout === 'separate') !== (choice === 'separate')) dismiss();
          }}>
            <option value="auto">{t('workspace.thermalAuto', { layout: t(automatic === 'diagram' ? 'workspace.thermalDiagram' : 'workspace.thermalReadouts') })}</option>
            {supportsDiagram && <option value="diagram">{t('workspace.thermalDiagram')}</option>}
            <option value="readouts">{t('workspace.thermalReadouts')}</option>
            <option value="side">{t('workspace.thermalSide')}</option>
            <option value="gauges">{t('workspace.thermalGauges')}</option>
            <option value="strip">{t('workspace.thermalStrip')}</option>
            <option value="separate">{t('workspace.thermalSeparate')}</option>
          </select>
        </label>}
      {controls.map((id, i) => {
        if (options && options !== id) return null;
        const hidden = layout.hidden.includes(id);
        const wide = layout.wide.includes(id);
        const name = panels[id]!.title;
        const sizeLabel = wide ? t('workspace.normal') : t('workspace.wide');
        const Icon = panelIcons[id];
        return <div key={id} className="ws-config" data-hidden={hidden} role="group" aria-label={name}>
          <span><Icon aria-hidden />{name}</span>
          <button title={t('queue.moveUp')} disabled={!i} onClick={() => move(id, controls[i - 1])}><ArrowUp /></button>
          <button title={t('queue.moveDown')} disabled={i === controls.length - 1} onClick={() => move(id, controls[i + 1])}><ArrowDown /></button>
          {resizable(id) && <button title={sizeLabel} aria-label={sizeLabel} disabled={hidden}
            onClick={() => toggle('wide', id)}>{wide ? <Minimize2 /> : <Maximize2 />}</button>}
          {id === 'print' ? <span className="ws-config-pad" /> : <button aria-label={hidden ? t('workspace.show', { name }) : t('workspace.hide', { name })}
            onClick={() => { toggle('hidden', id); if (options) dismiss(); }}>{hidden ? <EyeOff /> : <Eye />}</button>}
        </div>;
      })}
      {options ? <button className="ws-action" onClick={() => { toggle('collapsed', options); dismiss(); }}>
        {layout.collapsed.includes(options) ? <ChevronDown /> : <ChevronUp />}
        {layout.collapsed.includes(options) ? t('common.expand') : t('common.collapse')}
      </button> : <div className="ws-layout-actions">
        <button className="ws-action" onClick={() => save(defaults(mobile))}><RotateCcw />{t('stats.resetLayout')}</button>
        {footer}
      </div>}
    </WorkspaceDialog>}
  </>;
}
