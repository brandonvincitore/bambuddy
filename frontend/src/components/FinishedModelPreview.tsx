import { lazy, Suspense, useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';
import { Box, ChevronRight, Layers, Loader2 } from 'lucide-react';
import { api, getAuthToken, type PreviewPlate, type PreviewSource } from '../api/client';
import { ZoomablePoster } from './ZoomablePoster';
import { WorkspaceDialog } from './workspace/WorkspaceDialog';
import './finishedModelPreview.css';

const Viewer = lazy(() => import('./ModelViewer').then(({ ModelViewer }) => ({ default: ModelViewer })));

interface PreviewProps {
  source: PreviewSource;
  id: number;
  title: string;
  thumbnailUrl?: string | null;
  plateId?: number | null;
  /** A running job must never silently open the first of several plates. */
  current?: boolean;
  onClose: () => void;
}

function Poster({ url, fallback, loading }: { url?: string; fallback?: string | null; loading: boolean }) {
  const { t } = useTranslation();
  const [image, setImage] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const [broken, setBroken] = useState<string | null>(null);
  useEffect(() => {
    if (!url) return;
    const controller = new AbortController();
    let blobUrl: string | undefined;
    const token = getAuthToken();
    fetch(url, { signal: controller.signal, headers: token ? { Authorization: `Bearer ${token}` } : {} })
      .then(response => {
        if (!response.ok || response.status === 204) throw new Error('Missing plate image');
        return response.blob();
      })
      .then(blob => {
        if (controller.signal.aborted) return;
        blobUrl = URL.createObjectURL(blob);
        setImage(blobUrl);
      }).catch(() => { if (!controller.signal.aborted) setFailed(true); });
    return () => {
      controller.abort();
      if (blobUrl) URL.revokeObjectURL(blobUrl);
    };
  }, [url]);

  const src = image ?? fallback;
  const busy = loading || Boolean(url && !failed && !image);
  return <div className="finished-poster">
    {src && src !== broken && (busy
      ? <img src={src} alt={t('printers.printPreview')} onError={() => setBroken(src)} />
      : <ZoomablePoster src={src} alt={t('printers.printPreview')} onError={() => setBroken(src)} />)}
    {busy ? <div className="finished-wait" role="status">
      <Loader2 className="animate-spin" aria-hidden />{t(loading ? 'modelViewer.preparing' : 'common.loading')}
    </div> : (!src || src === broken) && <span>{t('modelViewer.noPreview')}</span>}
  </div>;
}

function Toolpath({ source, id, onClose, plate }: Pick<PreviewProps, 'source' | 'id' | 'onClose'> & { plate?: PreviewPlate }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  // Some sliced Library files contain G-code under a nonstandard ZIP path.
  // Leave discovery to the toolpath viewer, but never guess for a live job.
  if (!plate?.gcode && source !== 'library') return null;
  return <button type="button" className="finished-toolpath" onClick={() => {
    onClose();
    const target = source === 'archive' ? 'archive' : 'library_file';
    navigate(`/gcode-viewer?${target}=${id}${plate?.gcode ? `&plate=${plate.index}` : ''}`);
  }}><Layers aria-hidden />{t('modelViewer.toolpath')}<ChevronRight aria-hidden /></button>;
}

function PlatePreview({ source, id, plate, thumbnailUrl, onClose }: PreviewProps & { plate: PreviewPlate }) {
  const { t } = useTranslation();
  const [state, setState] = useState<'loading' | 'ready' | 'static'>('loading');
  const [angle, setAngle] = useState<'angle' | 'top'>(!plate.angle && plate.top ? 'top' : 'angle');
  const url = api.getModelPreviewUrl(source, id, plate.index, 'model');
  const image = plate[angle] ? api.getModelPreviewUrl(source, id, plate.index, angle) : undefined;
  const isStatic = state === 'static';

  return <>
    <div className="finished-stage">
      {!isStatic && <div className="finished-viewer" style={{ visibility: state === 'ready' ? 'visible' : 'hidden' }}>
        <Suspense fallback={null}>
          <Viewer fileType="glb" url={url} className="w-full h-full"
            onReady={() => setState('ready')} onUnavailable={() => setState('static')} />
        </Suspense>
      </div>}
      {state !== 'ready' && <Poster key={angle} url={image} loading={!isStatic}
        fallback={angle === 'angle' ? thumbnailUrl : null} />}
    </div>
    <div className="finished-footer">
      {isStatic ? <div className="finished-angles">
        {plate.top && (plate.angle || thumbnailUrl) ? (['angle', 'top'] as const).map(view =>
          <button type="button" key={view} aria-pressed={angle === view} onClick={() => setAngle(view)}>
            {t(`modelViewer.${view}`)}
          </button>) : <span>{t('printers.printPreview')}</span>}
      </div> : <span className="finished-hint"><Box aria-hidden />
        <span>{t('modelViewer.gestureHint')}</span><span>{t('modelViewer.touchHint')}</span>
      </span>}
      <Toolpath source={source} id={id} onClose={onClose} plate={plate} />
    </div>
  </>;
}

export function FinishedModelPreview(props: PreviewProps) {
  const { source, id, plateId, title, current, onClose, thumbnailUrl } = props;
  const { t } = useTranslation();
  const [selected, setSelected] = useState<number | null>(null);
  const { data, isPending } = useQuery({
    queryKey: ['model-preview', source, id],
    queryFn: ({ signal }) => api.getModelPreviewInfo(source, id, signal),
    retry: false, gcTime: 0, refetchOnWindowFocus: false,
  });
  const plates = data?.plates ?? [];
  const requested = selected ?? plateId;
  const index = current
    ? requested ?? (plates.length === 1 ? plates[0].index : null)
    : plates.some(p => p.index === requested) ? requested : plates[0]?.index;
  const plate = plates.find(p => p.index === index);

  return createPortal(<WorkspaceDialog title={title} close={onClose} className="finished-model">
    {!current && plates.length > 1 && <div className="finished-plates" role="group" aria-label={t('modelViewer.plates')}>
      {plates.map(item => <button key={item.index} type="button" aria-pressed={item.index === index}
        onClick={() => setSelected(item.index)}>{t('modelViewer.plateNumber', { number: item.index })}</button>)}
    </div>}
    {plate ? <PlatePreview {...props} plate={plate} key={`${source}-${id}-${plate.index}`}
      thumbnailUrl={current || plates.length === 1 ? thumbnailUrl : null} />
      : <div className="finished-stage"><Poster loading={isPending} fallback={thumbnailUrl} /></div>}
    {!plate && !isPending && source === 'library' && <div className="finished-footer">
      <Toolpath source={source} id={id} onClose={onClose} />
    </div>}
  </WorkspaceDialog>, document.body);
}
