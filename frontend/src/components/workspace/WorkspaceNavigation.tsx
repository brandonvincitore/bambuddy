import { useLayoutEffect, useRef, type Ref } from 'react';
import { Ellipsis, Moon, Search, Sun } from 'lucide-react';
import { Link, NavLink } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { useTheme } from '../../contexts/ThemeContext';
import type { WorkspaceLinks } from './workspaceLinks';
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

export function WorkspaceSections({ section, root }: Pick<WorkspaceLinks, 'section' | 'root'>) {
  const { t, i18n } = useTranslation();
  const links = section?.tabs ?? [];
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
  if (!section || links.length < 2) return null;
  return (
    <nav ref={tabs} className="ws-sections" aria-label={t(section.label)}>
      {links.map(({ id, path, label }) => <NavLink key={id} to={path}>{t(label)}</NavLink>)}
    </nav>
  );
}

export function WorkspaceNavigation({ links, pending, uploads, printer, clearPlate, moreOpen, moreButton, onMore, onFind }: {
  links: WorkspaceLinks; pending: number; uploads: number; printer?: Printer; clearPlate: boolean; moreOpen: boolean;
  moreButton: Ref<HTMLButtonElement>; onMore: () => void; onFind: () => void;
}) {
  const { t } = useTranslation();
  const { resolvedMode, setMode } = useTheme();
  const dark = resolvedMode === 'dark';
  const { main, settings, root, moreCurrent, dock } = links;
  const showStatus = root !== '/' && printer && printer.is_active !== false;
  const description = [showStatus && 'ws-home-status', clearPlate && 'ws-clear-plate'].filter(Boolean).join(' ');
  return (
    <nav className="ws-nav" aria-label={t('workspace.home')} inert={moreOpen}>
      <div className="ws-brand"><WorkspaceMark /> Bambuddy</div>
      {!dock && <button className="ws-desktop ws-finder-trigger" onClick={onFind} aria-haspopup="dialog"
        aria-label={t('workspace.findPage')} aria-keyshortcuts="Control+k Meta+k">
        <Search /><span>{t('workspace.findPage')}</span>
        <kbd aria-hidden>{/Mac|iPad|iPhone/.test(navigator.platform) ? '⌘K' : 'Ctrl K'}</kbd>
      </button>}
      {main.map(({ id, Icon, label, path, current }) =>
        <Link key={id} to={path} aria-label={id === 'printers' ? t(label) : undefined}
          aria-describedby={id === 'printers' && description ? description : undefined}
          aria-current={current ? 'page' : undefined}>
          {id === 'printers' && clearPlate ? <span className="ws-clear-plate" title={t('notifications.plateClearRequired')}>
            <Icon /><span id="ws-clear-plate" className="sr-only">{t('notifications.plateClearRequired')}</span>
          </span> : <Icon />}{t(label)}
          {id === 'printers' && showStatus && <WorkspaceStatus printer={printer} />}
          {path === '/files' && uploads > 0 && <span className="ws-count">{uploads}</span>}
          {id === 'queue' && pending > 0 && <span className="ws-count">{pending}</span>}
        </Link>)}
      <button ref={moreButton} onClick={onMore} aria-expanded={moreOpen} aria-haspopup="dialog"
        aria-current={moreCurrent ? 'page' : undefined}>
        <Ellipsis />{t('workspace.more')}
      </button>
      {!dock && <>
        <div className="ws-spacer" />
        <button className="ws-desktop" onClick={() => setMode(dark ? 'light' : 'dark')}>
          {dark ? <Sun /> : <Moon />}{dark ? t('settings.lightMode') : t('settings.darkMode')}
        </button>
        {settings && <Link className="ws-desktop" to={settings.path} aria-current={settings.current ? 'page' : undefined}>
          <settings.Icon />{t(settings.label)}
        </Link>}
      </>}
    </nav>
  );
}
