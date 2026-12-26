import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { ArrowUpRight, Box, Expand } from 'lucide-react';
import { api, type PreparedPrint } from '../../../api/client';
import { changeRequestUrl } from '../../../utils/preparedPrint';
import { FinishedModelPreview } from '../../FinishedModelPreview';

export function PlateImage({ item }: { item: PreparedPrint }) {
  const [failed, setFailed] = useState<string>();
  const thumbnail = api.getLibraryFilePlateThumbnail(item.file_id, item.plate_id);
  return failed === thumbnail ? <Box aria-hidden /> :
    <img alt="" loading="lazy" src={thumbnail} onError={() => setFailed(thumbnail)} />;
}

export function PlateThumbnail({ item }: { item: PreparedPrint }) {
  const { t } = useTranslation();
  const [preview, setPreview] = useState(false);
  return <>
    <button className="ws-prepared-thumb" type="button" onClick={() => setPreview(true)}
      aria-label={t('printers.printPreview') + ' · ' + item.title} aria-haspopup="dialog">
      <PlateImage item={item} /><Expand aria-hidden />
    </button>
    {preview && <FinishedModelPreview source="library" id={item.file_id} title={item.title}
      thumbnailUrl={api.getLibraryFilePlateThumbnail(item.file_id, item.plate_id)}
      current plateId={item.plate_id} onClose={() => setPreview(false)} />}
  </>;
}

export function PlateLinks({ item, review }: { item: PreparedPrint; review: boolean }) {
  const { t } = useTranslation();
  const changes = changeRequestUrl(item);
  if (!review && !changes) return null;
  return <div className="ws-prepared-actions">
    {review && <Link className="ws-action ws-primary" to={'/files?prepared=' + encodeURIComponent(item.id)}>
      {t('workspace.preparedReview')}
    </Link>}
    {changes && <a className="ws-action" href={changes} target="_blank" rel="noopener noreferrer">
      {t('workspace.preparedChanges')}<ArrowUpRight aria-hidden />
    </a>}
  </div>;
}
