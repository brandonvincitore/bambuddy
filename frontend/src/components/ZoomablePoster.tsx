import { RotateCcw, ZoomIn, ZoomOut } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useImageZoom } from '../hooks/useImageZoom';
import './modelViewer.css';

interface ZoomablePosterProps {
  src: string;
  alt: string;
  onError: () => void;
}

export function ZoomablePoster({ src, alt, onError }: ZoomablePosterProps) {
  const { t } = useTranslation();
  const { containerProps, imageProps, cursorClass, zoomIn, zoomOut, resetView } = useImageZoom(src, 1);

  return (
    <div className="absolute inset-0 w-full h-full flex flex-col">
      <div {...containerProps} className={`relative flex-1 min-h-0 overflow-hidden touch-none ${cursorClass}`}>
        <img {...imageProps} src={src} alt={alt} onError={onError}
          className="absolute inset-0 w-full h-full object-contain select-none" />
      </div>
      <div className="model-viewer-tools">
        <div>
          <button type="button" onClick={zoomOut} aria-label={t('fileManager.preview.zoomOut')}>
            <ZoomOut size={18} aria-hidden />
          </button>
          <button type="button" onClick={zoomIn} aria-label={t('fileManager.preview.zoomIn')}>
            <ZoomIn size={18} aria-hidden />
          </button>
          <button type="button" onClick={resetView} aria-label={t('fileManager.preview.resetZoom')}>
            <RotateCcw size={18} aria-hidden />
          </button>
        </div>
      </div>
    </div>
  );
}
