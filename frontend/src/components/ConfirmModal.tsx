import { useEffect, useId, type ReactNode } from 'react';
import { useDialogFocus } from '../hooks/useDialogFocus';
import { useTranslation } from 'react-i18next';
import { AlertTriangle, Loader2 } from 'lucide-react';
import { Card, CardContent } from './Card';
import { Button } from './Button';

interface ConfirmModalProps {
  title: string;
  message: string;
  subject?: string;
  confirmText?: string;
  cancelText?: string;
  cancelVariant?: 'primary' | 'secondary' | 'danger' | 'ghost';
  cardClassName?: string;
  // Tailwind z-index utility applied to the fixed overlay. Defaults to
  // ``z-50``. Use a higher value (e.g. ``z-[110]``) when this confirm
  // dialog is rendered from inside another modal that uses ``z-[100]`` —
  // without it the confirm dialog sits behind its parent (#1336 follow-up).
  overlayZIndex?: string;
  variant?: 'danger' | 'warning' | 'default';
  isLoading?: boolean;
  loadingText?: string;
  // Disable the confirm button without a loading spinner. Used when an
  // external precondition forbids the action (e.g. #1734 — a related queue
  // item is mid-print, so the archive delete must be blocked at the UI
  // layer too even though the backend will 409 anyway).
  confirmDisabled?: boolean;
  // Optional extra content rendered between the message and the buttons —
  // used for opt-in checkboxes (e.g. the "Also remove from statistics"
  // toggle in the archive delete confirmation, #1343).
  children?: ReactNode;
  // When false, a click on the backdrop and Escape do nothing; only the
  // buttons close it. For a dialog holding typed input (the maintenance
  // reset comment) that a stray click would otherwise throw away.
  dismissible?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}

export function ConfirmModal({
  title,
  message,
  subject,
  confirmText,
  cancelText,
  cancelVariant,
  cardClassName,
  overlayZIndex,
  variant = 'default',
  isLoading = false,
  loadingText,
  confirmDisabled = false,
  children,
  dismissible = true,
  onConfirm,
  onCancel,
}: ConfirmModalProps) {
  const { t } = useTranslation();
  const titleId = useId();
  const descriptionId = useId();
  const focus = useDialogFocus(!!subject, isLoading || !dismissible, onCancel);
  const resolvedConfirmText = confirmText ?? t('common.confirm');
  const resolvedCancelText = cancelText ?? t('common.cancel');
  const resolvedLoadingText = loadingText ?? t('common.loading');
  // Close on Escape key (but not while loading, nor when not dismissible)
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !isLoading && dismissible) onCancel();
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [onCancel, isLoading, dismissible]);

  const iconColor = {
    danger: 'text-red-600 dark:text-red-400',
    warning: 'text-yellow-600 dark:text-yellow-400',
    default: 'text-bambu-green',
  }[variant];

  return (
    <div
      ref={focus} tabIndex={-1} role="alertdialog" aria-modal="true" aria-labelledby={titleId} aria-describedby={descriptionId}
      className={`fixed inset-0 bg-black/50 flex items-center justify-center p-4 outline-none ${overlayZIndex ?? 'z-50'}`}
      onClick={isLoading || !dismissible ? undefined : onCancel}
    >
      <Card
        className={`w-full max-w-md ${cardClassName ?? ''}`}
        onClick={(e: React.MouseEvent) => e.stopPropagation()}
      >
        <CardContent className="p-6">
          <div className="flex items-start gap-4">
            <div className={`p-2 rounded-full bg-bambu-dark ${iconColor}`}>
              <AlertTriangle className="w-6 h-6" />
            </div>
            <div className="flex-1 min-w-0">
              <h3 id={titleId} className="text-lg font-semibold text-white mb-2">{title}</h3>
              <p id={descriptionId} className="text-bambu-gray text-sm whitespace-pre-line [overflow-wrap:anywhere]">
                {subject && <strong className="block text-white font-medium mb-2">{subject}</strong>}
                {message}
              </p>
              {children && <div className="mt-4">{children}</div>}
            </div>
          </div>
          <div className="flex gap-3 mt-6">
            <Button
              variant={cancelVariant ?? 'secondary'}
              onClick={onCancel}
              className="flex-1"
              disabled={isLoading}
            >
              {resolvedCancelText}
            </Button>
            <Button
              variant={variant === 'default' ? 'primary' : variant}
              onClick={onConfirm}
              className="flex-1"
              disabled={isLoading || confirmDisabled}
            >
              {isLoading ? (
                <>
                  <Loader2 className="w-4 h-4 mr-2 animate-spin" />
                  {resolvedLoadingText}
                </>
              ) : (
                resolvedConfirmText
              )}
            </Button>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
