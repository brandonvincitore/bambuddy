import { ArrowUpRight, Bug, Github, Info, Keyboard, MessageSquareText } from 'lucide-react';
import { Link, NavLink } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import type { WorkspaceLinks } from './workspaceLinks';

export function DockLinks({ links, close }: { links: WorkspaceLinks; close: () => void }) {
  const { t } = useTranslation();
  if (!links.overflow.length) return null;
  return <ul>
    {links.overflow.map(({ id, Icon, path, current, label }) =>
      <li key={id}>
        <Link to={path} onClick={close} aria-current={current ? 'page' : undefined}><Icon />{t(label)}</Link>
      </li>)}
  </ul>;
}

export function SystemLink({ version, close }: { version?: string; close: () => void }) {
  const { t } = useTranslation();
  return <li>
    <NavLink to="/system" onClick={close}>
      <Info />{t('system.title')}{version && <small aria-hidden>v{version}</small>}
    </NavLink>
  </li>;
}

export function WorkspaceTools({ dock, close, shortcuts, feedback, report }: {
  dock: boolean; close: () => void; shortcuts: () => void; feedback: () => void; report: () => void;
}) {
  const { t } = useTranslation();
  return <ul className="ws-more-tools">
    <li><button type="button" aria-haspopup="dialog" onClick={() => { close(); feedback(); }}>
      <MessageSquareText />{t('workspace.feedback')}
    </button></li>
    <li><button type="button" onClick={() => { close(); report(); }}>
      <Bug />{t('bugReport.title')}
    </button></li>
    <li><button type="button" aria-haspopup="dialog" onClick={shortcuts}>
      <Keyboard />{t('keyboardShortcuts.title')}{!dock && <kbd aria-hidden>?</kbd>}
    </button></li>
    <li><a href="https://github.com/maziggy/bambuddy" target="_blank" rel="noopener noreferrer">
      <Github />{t('nav.viewOnGithub')}<ArrowUpRight />
    </a></li>
  </ul>;
}
