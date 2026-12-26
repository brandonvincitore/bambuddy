import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useOutletContext } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { Ellipsis } from 'lucide-react';
import type { WorkspaceMode } from './WorkspaceNavigation';

// Preserve the inline toolbars in the fleet layout. In the workspace, put
// infrequent actions in a disclosure and leave the primary action in reach.
export function WorkspaceTools({ children }: { children: ReactNode }) {
  const workspace = useOutletContext<WorkspaceMode | null>();
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open) return;
    const dismiss = (event: Event) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener('pointerdown', dismiss);
    document.addEventListener('focusin', dismiss);
    return () => {
      document.removeEventListener('pointerdown', dismiss);
      document.removeEventListener('focusin', dismiss);
    };
  }, [open]);

  if (!workspace?.active) return <>{children}</>;
  return (
    <div className="ws-tools" ref={root} onKeyDown={event => {
      if (event.key === 'Escape' && open) {
        event.stopPropagation();
        setOpen(false);
        trigger.current?.focus();
      }
    }}>
      <button type="button" ref={trigger} aria-expanded={open} aria-label={t('printers.toolbar.actions')}
        title={t('workspace.more')} onClick={() => setOpen(value => !value)}>
        <Ellipsis size={20} />
      </button>
      {open && (
        <div className="ws-tools-panel" onClick={event => {
          if ((event.target as Element).closest('button:enabled, a')) {
            setOpen(false);
            trigger.current?.focus();
          }
        }}>
          {children}
        </div>
      )}
    </div>
  );
}
