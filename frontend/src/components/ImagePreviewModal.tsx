import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Image as ImageIcon, Loader2, RotateCcw, ZoomIn, ZoomOut } from 'lucide-react';
import { api, getAuthToken } from '../api/client';
import { formatFileSize } from '../utils/file';
import { PreviewModalShell, previewIconButtonClass } from './PreviewModalShell';
import { useImageZoom } from '../hooks/useImageZoom';
import { usePreviewFullscreen } from '../hooks/usePreviewFullscreen';

// The whole file is fetched into memory before it is shown, so a multi-hundred
// megabyte scan gets the same notice the other previews give instead of a tab
// that stops responding (#2976).
export const IMAGE_PREVIEW_MAX_BYTES = 50 * 1024 * 1024;

interface ImagePreviewModalProps {
  libraryFileId: number;
  filename: string;
  fileSize: number;
  onClose: () => void;
}

export function ImagePreviewModal({ libraryFileId, filename, fileSize, onClose }: ImagePreviewModalProps) {
  const { t } = useTranslation();
  const fullscreen = usePreviewFullscreen();
  const { isFullscreen, toggleFullscreen } = fullscreen;
  const [src, setSrc] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { containerProps, imageProps, cursorClass, zoomIn, zoomOut, resetView } = useImageZoom(src);

  useEffect(() => {
    let cancelled = false;
    let objectUrl: string | null = null;
    setSrc(null);
    setLoaded(false);
    setError(null);

    if (fileSize > IMAGE_PREVIEW_MAX_BYTES) {
      setError(t('fileManager.preview.tooLarge', { size: formatFileSize(fileSize) }));
      return;
    }

    const headers: HeadersInit = {};
    const token = getAuthToken();
    if (token) headers['Authorization'] = `Bearer ${token}`;

    (async () => {
      // Fetched rather than pointed at with <img src>: the download endpoint
      // wants the bearer token, which an <img> cannot send.
      const res = await fetch(api.getLibraryFileDownloadUrl(libraryFileId), { headers });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const blob = await res.blob();
      if (cancelled) return;
      objectUrl = URL.createObjectURL(blob);
      setSrc(objectUrl);
    })().catch((err: unknown) => {
      console.error('[image-preview] load failed', err);
      if (!cancelled) setError(t('fileManager.preview.error'));
    });

    return () => {
      cancelled = true;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [libraryFileId, fileSize, t]);

  return (
    <PreviewModalShell
      title={filename}
      fullscreen={fullscreen}
      onClose={onClose}
      icon={<ImageIcon className="w-5 h-5 text-bambu-green flex-shrink-0" />}
      actions={
        src ? (
          <>
            <button
              onClick={zoomOut}
              className={previewIconButtonClass}
              aria-label={t('fileManager.preview.zoomOut')}
            >
              <ZoomOut className="w-4 h-4" />
            </button>
            <button
              onClick={zoomIn}
              className={previewIconButtonClass}
              aria-label={t('fileManager.preview.zoomIn')}
            >
              <ZoomIn className="w-4 h-4" />
            </button>
            <button onClick={resetView} className={previewIconButtonClass} aria-label={t('fileManager.preview.resetZoom')}>
              <RotateCcw className="w-4 h-4" />
            </button>
          </>
        ) : undefined
      }
    >
      <div
        {...containerProps}
        data-testid="image-preview-content"
        className={`relative flex-1 min-h-0 overflow-hidden bg-bambu-dark flex items-center justify-center touch-none ${
          isFullscreen ? '' : 'rounded-b-lg'
        } ${cursorClass}`}
        onDoubleClick={toggleFullscreen}
      >
        {error ? (
          <p className="text-bambu-gray text-center p-6">{error}</p>
        ) : (
          <>
            {src && (
              <img
                {...imageProps}
                src={src}
                alt={filename}
                onLoad={() => setLoaded(true)}
                onError={() => setError(t('fileManager.preview.error'))}
                className="max-w-full max-h-full object-contain select-none"
              />
            )}
            {!loaded && (
              <div className="absolute inset-0 flex items-center justify-center pointer-events-none">
                <Loader2 className="w-8 h-8 text-bambu-green animate-spin" />
              </div>
            )}
          </>
        )}
      </div>
    </PreviewModalShell>
  );
}
