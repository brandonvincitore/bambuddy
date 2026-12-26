import { useEffect, useRef } from 'react';

/** Keep keyboard navigation inside the active dialog and return to the trigger on close. */
export function useDialogFocus(open: boolean, pending: boolean, onClose: () => void, escape: 'capture' | 'delegate' = 'capture') {
  const ref = useRef<HTMLDivElement>(null);
  const close = useRef(onClose);
  close.current = onClose;
  const busy = useRef(pending);
  busy.current = pending;
  useEffect(() => {
    const dialog = ref.current;
    if (!open || !dialog) return;
    const trigger = document.activeElement;
    if (!dialog.contains(trigger)) dialog.focus({ preventScroll: true });
    const onKey = (event: KeyboardEvent) => {
      if (!dialog.contains(document.activeElement)) return;
      if (event.key === 'Escape' && escape === 'capture') {
        event.preventDefault();
        event.stopImmediatePropagation();
        if (!busy.current) close.current();
      } else if (event.key === 'Tab') {
        const controls = [...dialog.querySelectorAll<HTMLElement>(
          'button, input, select, textarea, a[href], summary, [tabindex]',
        )].filter(el => el.tabIndex >= 0 && !el.matches(':disabled') &&
          !el.closest('[hidden],[inert]') && el.checkVisibility?.({ visibilityProperty: true }) !== false);
        const first = controls[0];
        const last = controls[controls.length - 1];
        if (!first || (event.shiftKey && [dialog, first].includes(document.activeElement as HTMLElement)) ||
            (!event.shiftKey && document.activeElement === last)) {
          event.preventDefault();
          (event.shiftKey ? last : first)?.focus();
        }
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => {
      window.removeEventListener('keydown', onKey, true);
      if (trigger instanceof HTMLElement && trigger.isConnected) trigger.focus();
    };
  }, [open, escape]);
  return ref;
}
