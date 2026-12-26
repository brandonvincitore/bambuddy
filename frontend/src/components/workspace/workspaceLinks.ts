import { BarChart3, CalendarDays, Disc3, House, Layers, Settings, Wrench } from 'lucide-react';

const library = [
  { id: 'files', path: '/files', label: 'nav.files' },
  { id: 'archives', path: '/archives', label: 'nav.archives' },
  { id: 'projects', path: '/projects', label: 'nav.projects' },
  { id: 'makerworld', path: '/model-sources', label: 'nav.modelSources' },
];
const insights = [
  { id: 'stats', path: '/stats', label: 'nav.stats' },
  { id: 'finance', path: '/finance', label: 'nav.finance' },
];

const destinations = [
  { id: 'printers', path: '/', Icon: House, label: 'workspace.home' },
  { id: 'library', tabs: library, Icon: Layers, label: 'settings.libraryBadge' },
  { id: 'inventory', path: '/inventory', Icon: Disc3, label: 'nav.inventory' },
  { id: 'queue', path: '/queue', Icon: CalendarDays, label: 'queue.tabs.queue' },
  { id: 'insights', tabs: insights, Icon: BarChart3, label: 'workspace.insights', desktop: true },
  { id: 'maintenance', path: '/maintenance', Icon: Wrench, label: 'nav.maintenance', desktop: true },
  { id: 'settings', path: '/settings', Icon: Settings, label: 'nav.settings', desktop: true },
];

export function workspaceGroup(id: string) {
  if (id === 'printers') return 'workspace.home';
  return destinations.find(item => item.tabs?.some(tab => tab.id === id))?.label;
}

// Start with the user's permission-filtered sidebar. A section owns all its
// tabs, even when its first tab is hidden or its link moves to the phone menu.
export function workspaceLinks(visible: string[], pathname: string, dock: boolean) {
  const root = '/' + pathname.split('/')[1];
  const extra = new Set(visible);
  const links = destinations.flatMap(item => {
    const tabs = item.tabs?.filter(tab => visible.includes(tab.id)) ?? [];
    const path = tabs[0]?.path ?? item.path;
    if (!path || (!item.tabs && item.id !== 'printers' && !visible.includes(item.id))) return [];
    extra.delete(item.id);
    for (const tab of tabs) extra.delete(tab.id);
    const current = root === path || tabs.some(tab => tab.path === root) ||
      (item.id === 'settings' && root === '/groups');
    return [{ ...item, tabs, path, current }];
  });
  const main = links.filter(link => !dock || !link.desktop);
  const overflow = links.filter(link => dock && link.desktop);
  return {
    dock, root, overflow, extra: [...extra],
    main: main.filter(item => item.id !== 'settings'),
    settings: main.find(item => item.id === 'settings'),
    section: links.find(link => link.current && link.tabs.length),
    moreCurrent: !main.some(link => link.current),
  };
}

export type WorkspaceLinks = ReturnType<typeof workspaceLinks>;
