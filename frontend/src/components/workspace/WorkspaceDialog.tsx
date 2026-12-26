import { useEffect, useRef, type ReactNode } from 'react';
import { ChevronLeft, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';

export function WorkspaceDialog({ title, close, back, children, className = '' }: {
  title: string; close: () => void; back?: () => void; children: ReactNode; className?: string;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const { t } = useTranslation();
  useEffect(() => {
    const dialog = ref.current!;
    // Capture before showModal. React unmounts the element before passive
    // cleanup, so browsers cannot always restore focus by themselves.
    const trigger = document.activeElement;
    dialog.showModal();
    return () => {
      dialog.close();
      if (trigger instanceof HTMLElement && trigger.isConnected) trigger.focus({ preventScroll: true });
    };
  }, []);
  return <dialog ref={ref} className={`ws-dialog ${className}`} aria-label={title} onCancel={close}
    onClick={e => { if (e.target === e.currentTarget) close(); }}>
    <div>
      <header>
        {back && <button type="button" aria-label={t('common.back')} onClick={back}><ChevronLeft /></button>}
        <h2>{title}</h2>
        <button type="button" aria-label={t('common.close')} onClick={close}><X /></button>
      </header>
      {children}
    </div>
  </dialog>;
}
