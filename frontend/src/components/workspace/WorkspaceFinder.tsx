import { useEffect, useId, useRef, useState } from 'react';
import { Boxes, ChevronRight, Disc3, GanttChart, History, ListChecks, Palette, PanelsTopLeft, Search, type LucideIcon } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';
import { useAuth } from '../../contexts/AuthContext';
import { useUiSettings } from '../../hooks/useUiSettings';
import { WorkspaceDialog } from './WorkspaceDialog';

interface Destination {
  id: string;
  to: string;
  icon: LucideIcon;
  labelKey: string;
}
const shortcuts: (Destination & { parent: string })[] = [
  { parent: 'inventory', id: 'installed', to: '/inventory?installation=installed', labelKey: 'inventory.installedSpools', icon: Disc3 },
  { parent: 'inventory', id: 'stored', to: '/inventory?installation=stored', labelKey: 'inventory.storedSpools', icon: Boxes },
  { parent: 'settings', id: 'style', to: '/settings?section=workspace', labelKey: 'workspace.style', icon: PanelsTopLeft },
  { parent: 'settings', id: 'appearance', to: '/settings?section=appearance', labelKey: 'settings.appearance', icon: Palette },
  { parent: 'queue', id: 'history', to: '/queue?tab=history', labelKey: 'queue.tabs.history', icon: History },
  { parent: 'queue', id: 'todo', to: '/queue?tab=todo', labelKey: 'queueTodo.title', icon: ListChecks },
  { parent: 'queue', id: 'timeline', to: '/queue?tab=timeline', labelKey: 'queue.tabs.timeline', icon: GanttChart },
];

const groups: Record<string, string> = {
  printers: 'workspace.home', files: 'settings.libraryBadge', archives: 'settings.libraryBadge',
  projects: 'settings.libraryBadge', makerworld: 'settings.libraryBadge', stats: 'workspace.insights',
  finance: 'workspace.insights',
};

// Find destinations on-device. Reuse the permission-filtered navigation
// and never send the search string to a server or keep a browsing history.
export function WorkspaceFinder({ pages, close }: { pages: Destination[]; close: () => void }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { hasPermission } = useAuth();
  const assignments = hasPermission('inventory:view_assignments');
  const { data: settings } = useUiSettings({ enabled: !assignments && pages.some(page => page.id === 'inventory') });
  const locate = assignments || settings?.spoolman_enabled === true;
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const search = useRef<HTMLInputElement>(null);
  const selected = useRef<HTMLLIElement>(null);
  const listId = useId();
  const aliases: Record<string, string[]> = {
    printers: ['workspace.title', 'workspace.camera', 'workspace.temperatures'],
    inventory: ['inventory.title', 'inventory.spools'],
    files: ['workspace.upload'],
    archives: ['archives.title'],
    appearance: ['settings.theme', 'settings.darkMode', 'settings.lightMode'],
    style: ['workspace.focus', 'workspace.studio'],
  };
  const words = query.trim().toLocaleLowerCase().split(/\s+/);
  const parents = new Map(pages.map(page => [page.id, page.labelKey]));
  const destinations = [
    ...pages.map(page => ({ ...page, groupKey: groups[page.id] })),
    ...shortcuts.filter(page => parents.has(page.parent) && (page.parent !== 'inventory' || locate)).map(page => ({ ...page, groupKey: parents.get(page.parent) })),
  ];
  const matches = destinations.map(page => {
    const label = t(page.labelKey);
    const group = page.groupKey ? t(page.groupKey) : undefined;
    // Include "spools" in both shelf destinations, so a query can combine
    // "installed" or "in storage" with either inventory terminology.
    const extra = page.id === 'installed' || page.id === 'stored' ? [t('inventory.spools')] : [];
    const terms = [label, group, ...extra, ...(aliases[page.id] ?? []).map(key => t(key))].join(' ').toLocaleLowerCase();
    return { ...page, label, group, terms };
  }).filter(page => words.every(word => page.terms.includes(word)));
  const index = Math.max(0, Math.min(active, matches.length - 1));
  const visit = (to: string) => { close(); navigate(to); };

  useEffect(() => { search.current?.focus(); }, []);
  useEffect(() => { selected.current?.scrollIntoView?.({ block: 'nearest' }); }, [index, query]);

  return <WorkspaceDialog title={t('workspace.jump')} close={close} className="ws-finder">
    <div className="ws-find-field">
      <Search />
      <input ref={search} type="search" role="combobox" aria-expanded aria-autocomplete="list"
        aria-controls={listId} aria-activedescendant={matches[index] ? listId + '-' + index : undefined}
        aria-label={t('workspace.findPage')} placeholder={t('workspace.findPage')} value={query}
        onChange={event => { setQuery(event.target.value); setActive(0); }}
        onKeyDown={event => {
          if (event.nativeEvent.isComposing || matches.length === 0) return;
          if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            event.preventDefault();
            setActive((index + (event.key === 'ArrowDown' ? 1 : -1) + matches.length) % matches.length);
          } else if (event.key === 'Enter') {
            event.preventDefault();
            visit(matches[index].to);
          }
        }} />
    </div>
    <ul id={listId} role="listbox" aria-label={t('workspace.jump')}>
      {matches.map(({ to, icon: Icon, label, group }, i) =>
        <li key={to} role="option" id={listId + '-' + i} aria-selected={index === i}
          ref={index === i ? selected : undefined} onClick={() => visit(to)}>
          <Icon />{label}{group && <small>{group}</small>}<ChevronRight />
        </li>)}
    </ul>
    {!matches.length && <p role="status">{t('inventory.noResults')}</p>}
  </WorkspaceDialog>;
}
