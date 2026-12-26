import { fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WorkspaceGrid } from '../../components/workspace/WorkspaceGrid';

const panels = {
  print: { title: 'Current print', body: 'Layer 12' },
  camera: { title: 'Live camera', body: 'Camera feed' },
  prepared: null,
  filament: { title: 'Filament', body: 'PLA' },
  temperatures: { title: 'Temperatures', body: '220°C' },
  cooling: { title: 'Cooling', body: '100%' },
  queue: { title: 'Up next', body: 'Empty' },
};
const storage = new Map<string, string>();
const name = 'Temperatures & cooling';
const combined = () => screen.getByRole('region', { name });
const selector = () => screen.getByRole('combobox', { name });

function grid(workspaceStyle: 'focus' | 'studio' = 'focus', customizing = true, supportsDiagram = true) {
  return <WorkspaceGrid preferenceKey="workspace:test" workspaceStyle={workspaceStyle} printing
    supportsDiagram={supportsDiagram} compactThermal={<><span>220°C</span><span>100%</span></>}
    panels={panels} customizing={customizing} close={vi.fn()} preferences={null} footer={null} />;
}

describe('Workspace temperature and fan layouts', () => {
  beforeEach(() => {
    storage.clear();
    vi.mocked(localStorage.getItem).mockImplementation(key => storage.get(key) ?? null);
    vi.mocked(localStorage.setItem).mockImplementation((key, value) => { storage.set(key, value); });
    HTMLDialogElement.prototype.showModal = function () { this.open = true; };
    HTMLDialogElement.prototype.close = function () { this.open = false; };
  });
  afterEach(() => {
    vi.mocked(localStorage.getItem).mockReset();
    vi.mocked(localStorage.setItem).mockReset();
    vi.restoreAllMocks();
  });

  it('pairs Filament with Readouts in Focus and Diagram in Studio', () => {
    const view = render(grid());
    const filament = screen.getByRole('region', { name: 'Filament' });
    expect(selector()).toHaveValue('auto');
    expect(combined()).toHaveAttribute('data-thermal', 'readouts');
    expect(combined().previousElementSibling).toBe(filament);
    expect(filament).not.toHaveClass('ws-wide');
    expect(combined()).not.toHaveClass('ws-wide');
    view.rerender(grid('studio'));
    expect(combined()).toHaveAttribute('data-thermal', 'diagram');
    expect(combined().previousElementSibling).toBe(filament);
    expect(combined()).not.toHaveClass('ws-wide');
    expect(screen.getByRole('region', { name: 'Up next' })).toHaveClass('ws-wide');

    const controls = within(screen.getByRole('group', { name }));
    fireEvent.click(controls.getByTitle('Full width'));
    expect(combined()).toHaveClass('ws-wide');
    expect(filament).toHaveClass('ws-wide');
    fireEvent.click(controls.getByTitle('Default width'));
    expect(combined()).not.toHaveClass('ws-wide');
    expect(filament).not.toHaveClass('ws-wide');
  });

  it('keeps Filament beside the compact card when an idle camera is unavailable or hidden', () => {
    const idle = (camera: typeof panels.camera | null) => <WorkspaceGrid preferenceKey="workspace:test"
      workspaceStyle="studio" supportsDiagram compactThermal="Readings" panels={{ ...panels, camera }}
      customizing close={vi.fn()} preferences={null} footer={null} />;
    const view = render(idle(null));
    const print = screen.getByRole('region', { name: 'Current print' });
    const filament = screen.getByRole('region', { name: 'Filament' });
    const expectPair = () => {
      expect(print).toHaveClass('ws-wide');
      expect(combined().previousElementSibling).toBe(filament);
      expect(filament).not.toHaveClass('ws-wide');
      expect(combined()).not.toHaveClass('ws-wide');
      expect(screen.getByRole('region', { name: 'Up next' })).toHaveClass('ws-wide');
    };
    expectPair();
    view.rerender(idle(panels.camera));
    expect(print).not.toHaveClass('ws-wide');
    fireEvent.click(screen.getByRole('button', { name: 'Hide Live camera' }));
    expectPair();
    fireEvent.click(screen.getByRole('button', { name: 'Show Live camera' }));
    expect(print).not.toHaveClass('ws-wide');
  });

  it.each(['diagram', 'readouts', 'side', 'gauges', 'strip'])('keeps an explicit %s layout across styles and reloads', mode => {
    const view = render(grid('studio'));
    fireEvent.change(selector(), { target: { value: mode } });
    view.unmount();

    render(grid('focus'));
    expect(selector()).toHaveValue(mode);
    expect(combined()).toHaveAttribute('data-thermal', mode);
    expect(within(combined()).getByText('220°C')).toBeVisible();
    expect(within(combined()).getByText('100%')).toBeVisible();
    fireEvent.change(selector(), { target: { value: 'auto' } });
    expect(combined()).toHaveAttribute('data-thermal', 'readouts');
  });

  it('uses Readouts on other printers without losing an H2D diagram preference', () => {
    const view = render(grid());
    fireEvent.change(selector(), { target: { value: 'diagram' } });
    expect(combined()).toHaveAttribute('data-thermal', 'diagram');
    view.rerender(grid('studio', true, false));
    expect(combined()).toHaveAttribute('data-thermal', 'readouts');
    expect(within(selector()).queryByRole('option', { name: 'Diagram' })).toBeNull();
    view.rerender(grid('focus'));
    expect(selector()).toHaveValue('diagram');
    expect(combined()).toHaveAttribute('data-thermal', 'diagram');
  });

  it('can separate both panels without splitting the print and camera', () => {
    render(grid());
    fireEvent.change(selector(), { target: { value: 'separate' } });
    expect(screen.queryByRole('region', { name })).toBeNull();
    expect(screen.getByRole('region', { name: 'Temperatures' })).toHaveTextContent('220°C');
    expect(screen.getByRole('region', { name: 'Cooling' })).toHaveTextContent('100%');
    expect(screen.getByRole('region', { name: 'Current print' })).toHaveTextContent('Camera feed');
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
    expect(combined()).toBeVisible();
  });

  it('moves both readings as one panel and remembers its collapsed state', () => {
    const view = render(grid('focus', false));
    const previous = combined().previousElementSibling?.getAttribute('aria-label') ?? '';
    expect(previous).toBeTruthy();
    fireEvent.click(within(combined()).getByRole('button', { name: name + ' options' }));
    const options = within(screen.getByRole('dialog'));
    fireEvent.click(options.getByTitle('Move Up'));
    expect(combined().nextElementSibling).toHaveAccessibleName(previous);
    fireEvent.click(options.getByRole('button', { name: 'Collapse' }));
    view.unmount();

    render(grid('studio', false));
    expect(combined().nextElementSibling).toHaveAccessibleName(previous);
    expect(combined()).toHaveClass('ws-collapsed');
    fireEvent.click(within(combined()).getByRole('button', { expanded: false }));
    expect(within(combined()).getByText('220°C')).toBeVisible();
    expect(within(combined()).getByText('100%')).toBeVisible();
  });

  it.each(['temperatures', 'cooling'])('respects a previously hidden %s panel', hidden => {
    storage.set('workspace:test:desktop', JSON.stringify({
      order: Object.keys(panels).filter(id => id !== 'prepared'), hidden: [hidden], collapsed: [], wide: [],
    }));
    render(grid());
    expect(screen.queryByRole('region', { name })).toBeNull();
    expect(screen.queryByText(hidden === 'cooling' ? '100%' : '220°C')).toBeNull();
    expect(screen.getByText(hidden === 'cooling' ? '220°C' : '100%')).toBeVisible();
  });

  it('leaves phone panels separate and keeps the desktop layout preference intact', () => {
    const view = render(grid());
    fireEvent.change(selector(), { target: { value: 'gauges' } });
    expect(combined()).toHaveAttribute('data-thermal', 'gauges');
    const desktop = storage.get('workspace:test:desktop');
    expect(desktop).toBeDefined();
    view.unmount();

    const matchMedia = window.matchMedia;
    vi.spyOn(window, 'matchMedia').mockImplementation(query => ({
      ...matchMedia(query), matches: query === '(max-width: 760px)',
    }));
    render(grid('studio'));
    expect(screen.queryByRole('combobox', { name })).toBeNull();
    expect(screen.getByRole('region', { name: 'Temperatures' })).toBeVisible();
    expect(screen.getByRole('region', { name: 'Cooling' })).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Hide Cooling' }));
    expect(storage.has('workspace:test:mobile')).toBe(true);
    expect(storage.get('workspace:test:desktop')).toBe(desktop);
  });
});
