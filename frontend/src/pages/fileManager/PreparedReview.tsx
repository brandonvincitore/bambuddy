import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { api, ApiError } from '../../api/client';
import { useAuth } from '../../contexts/AuthContext';
import { WorkspaceDialog } from '../../components/workspace/WorkspaceDialog';
import { PrintModal } from '../../components/PrintModal';

const uuid = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i;

/** A prepared link names one reviewed slice. Never inherit Library's selection,
 *  variant group, or a partially submitted multi-file job. */
export function PreparedReview({ id, onClose }: { id: string; onClose: () => void }) {
  const { t } = useTranslation();
  const client = useQueryClient();
  const { user, authEnabled, hasPermission, hasAnyPermission, loading } = useAuth();
  const permitted = hasPermission('queue:create') && hasAnyPermission('library:read_all', 'library:read_own');
  const valid = uuid.test(id);
  const review = useQuery({
    queryKey: ['prepared-review', authEnabled, user?.id, id],
    queryFn: () => api.getPreparedPrint(id),
    enabled: !loading && permitted && valid,
    retry: false,
    gcTime: 0,
    refetchOnMount: 'always',
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });
  const item = review.data;
  const denied = !loading && !permitted;
  const unavailable = !valid || (review.error instanceof ApiError && [403, 404, 409].includes(review.error.status))
    || (!!item && item.id !== id);
  if (loading || denied || unavailable || !item || !review.isFetchedAfterMount || review.isError) {
    return <WorkspaceDialog title={t('workspace.reviewPrint')} close={onClose}>
      {denied ? <p role="alert">{t('fileManager.noPermissionAddToQueue')}</p>
        : unavailable ? <>
          <p role="alert">{t('preparedReview.unavailable')}</p>
          <Link to="/" className="ws-action">{t('workspace.home')}</Link>
        </> : review.isError ? <>
          <p role="alert">{t('common.errorLoading')}</p>
          <button className="ws-action" type="button" onClick={() => void review.refetch()}>{t('common.retry')}</button>
        </> : <p role="status">{t('common.loading')}</p>}
    </WorkspaceDialog>;
  }

  return <PrintModal
    mode="create"
    libraryFileId={item.file_id}
    archiveName={item.title}
    initialSelectedPrinterIds={[item.printer_id]}
    preselectPlateId={item.plate_id}
    prepared={item}
    onClose={onClose}
    onSuccess={() => {
      // The queue transaction consumes this entry. Closing alone leaves it on Home.
      void client.invalidateQueries({ queryKey: ['prepared-prints'] });
      void client.invalidateQueries({ queryKey: ['library-files'] });
      void client.invalidateQueries({ queryKey: ['archives'] });
    }}
  />;
}
