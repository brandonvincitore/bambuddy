import { useLayoutEffect, useRef, type Ref } from 'react';
import { BarChart3, CalendarDays, Disc3, Ellipsis, House, Layers, Moon, Search, Settings, Sun, Wrench } from 'lucide-react';
import { Link, NavLink, useLocation } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { useTheme } from '../../contexts/ThemeContext';
import type { WorkspaceStyle } from './useWorkspaceStyle';
import { WorkspaceMark } from './WorkspaceMark';
import { WorkspaceStatus } from './WorkspaceStatus';
import type { Printer } from '../../api/client';
import './navigation.css';
import './workspace.css';
import './sections.css';
import './finish.css';
import './studio.css';
import './thermal.css';

export interface WorkspaceMode {
  active: boolean;
  setActive: (value: boolean) => void;
  visible: string[];
  preferenceKey: string;
  selectedPrinterId?: number;
  selectPrinter: (id: number) => void;
  style: WorkspaceStyle;
  setStyle: (style: WorkspaceStyle) => void;
}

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

function useSection(visible: string[]) {
  const { pathname } = useLocation();
  const root = '/' + pathname.split('/')[1];
  const section = [library, insights].find(group => group.some(item => item.path === root));
  return { root, section, links: section?.filter(item => visible.includes(item.id)) ?? [] };
}

export function WorkspaceSections({ visible }: { visible: string[] }) {
  const { t, i18n } = useTranslation();
  const { section, links, root } = useSection(visible);
  const tabs = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    const bar = tabs.current;
    const current = bar?.querySelector('[aria-current=page]');
    if (!bar || !current) return;
    const reveal = () => {
      const bounds = bar.getBoundingClientRect();
      const tab = current.getBoundingClientRect();
      if (tab.left < bounds.left || tab.right > bounds.right) {
        bar.scrollLeft += (tab.left + tab.right - bounds.left - bounds.right) / 2;
      }
    };
    reveal();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(reveal);
    observer.observe(bar);
    observer.observe(current);
    return () => observer.disconnect();
  }, [root, links.length, i18n.language]);
  if (links.length < 2 || !links.some(item => item.path === root)) return null;
  return (
    <nav ref={tabs} className="ws-sections" aria-label={t(section === library ? 'settings.libraryBadge' : 'workspace.insights')}>
      {links.map(({ id, path, label }) => <NavLink key={id} to={path}>{t(label)}</NavLink>)}
    </nav>
  );
}

export function WorkspaceNavigation({ visible, pending, uploads, printer, moreOpen, moreButton, onMore, onFind }: {
  visible: string[]; pending: number; uploads: number; printer?: Printer; moreOpen: boolean;
  moreButton: Ref<HTMLButtonElement>; onMore: () => void; onFind: () => void;
}) {
  const { t } = useTranslation();
  const { resolvedMode, setMode } = useTheme();
  const dark = resolvedMode === 'dark';
  const { section, root } = useSection(visible);
  const libraryHome = library.find(item => visible.includes(item.id));
  const items = [
    { id: 'printers', path: '/', Icon: House, label: t('workspace.home') },
    { id: libraryHome?.id ?? 'files', path: libraryHome?.path ?? '/files', group: library, Icon: Layers, label: t('settings.libraryBadge') },
    { id: 'inventory', path: '/inventory', Icon: Disc3, label: t('nav.inventory') },
    { id: 'queue', path: '/queue', Icon: CalendarDays, label: t('queue.tabs.queue') },
    { id: 'stats', path: '/stats', group: insights, Icon: BarChart3, label: t('workspace.insights') },
    { id: 'maintenance', path: '/maintenance', Icon: Wrench, label: t('nav.maintenance') },
  ].filter(item => visible.includes(item.id) || item.id === 'printers');
  const showStatus = root !== '/' && printer && printer.is_active !== false;
  const selected = items.find(item => item.path === root || (section && item.group === section));
  const settings = root === '/settings' || root === '/groups';
  const more = !selected && !settings;
  return (
    <nav className="ws-nav" aria-label={t('workspace.home')} inert={moreOpen}>
      <div className="ws-brand"><WorkspaceMark /> Bambuddy</div>
      <button className="ws-desktop ws-finder-trigger" onClick={onFind} aria-haspopup="dialog"
        aria-label={t('workspace.findPage')} aria-keyshortcuts="Control+k Meta+k">
        <Search /><span>{t('workspace.findPage')}</span>
        <kbd aria-hidden>{/Mac|iPad|iPhone/.test(navigator.platform) ? '⌘K' : 'Ctrl K'}</kbd>
      </button>
      {items.map(({ id, Icon, label, path }) =>
        <Link key={id} to={path} aria-label={id === 'printers' ? label : undefined}
          aria-describedby={id === 'printers' && showStatus ? 'ws-home-status' : undefined}
          aria-current={selected?.id === id ? 'page' : undefined}
          className={id === 'stats' || id === 'maintenance' ? 'ws-desktop' : ''}>
          <Icon />{label}
          {id === 'printers' && showStatus && <WorkspaceStatus printer={printer} />}
          {id === 'files' && uploads > 0 && <span className="ws-count">{uploads}</span>}
          {id === 'queue' && pending > 0 && <span className="ws-count">{pending}</span>}
        </Link>)}
      <button ref={moreButton} onClick={onMore} aria-expanded={moreOpen} aria-haspopup="dialog" aria-current={more ? 'page' : undefined}
        className={settings || selected?.id === 'stats' || selected?.id === 'maintenance' ? 'ws-mobile-current' : ''}>
        <Ellipsis />{t('workspace.more')}
      </button>
      <div className="ws-spacer" />
      <button className="ws-desktop" onClick={() => setMode(dark ? 'light' : 'dark')}>
        {dark ? <Sun /> : <Moon />}{dark ? t('settings.lightMode') : t('settings.darkMode')}
      </button>
      {visible.includes('settings') && <Link className="ws-desktop" to="/settings" aria-current={settings ? 'page' : undefined}><Settings />{t('nav.settings')}</Link>}
    </nav>
  );
}
