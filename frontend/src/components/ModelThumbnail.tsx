import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

// Keep a thumbnail in a selectable card independent of the row's click and
// double-click handlers. The columns view manages its own tab order.
export function ModelThumbnail({ name, onPreview, className, children, tabIndex, label }: {
  name: string;
  onPreview?: () => void;
  className: string;
  children: ReactNode;
  tabIndex?: number;
  label?: string;
}) {
  const { t } = useTranslation();
  if (!onPreview) return <div className={className}>{children}</div>;
  return (
    <button
      type="button"
      aria-label={`${label ?? t('fileManager.preview3d')} ${name}`}
      tabIndex={tabIndex}
      className={`${className} cursor-zoom-in focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-bambu-green`}
      onClick={event => {
        event.stopPropagation();
        onPreview();
      }}
      onDoubleClick={event => event.stopPropagation()}
      onKeyDown={event => {
        if (event.key === 'Enter' || event.key === ' ') event.stopPropagation();
      }}
    >
      {children}
    </button>
  );
}
