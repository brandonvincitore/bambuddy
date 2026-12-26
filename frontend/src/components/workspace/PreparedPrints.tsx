import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { AlertTriangle, X } from 'lucide-react';
import { api, type PreparedPrint } from '../../api/client';
import { PlateLinks, PlateThumbnail } from './workshop/Plate';
import { WorkspaceDialog } from './WorkspaceDialog';
import { JobFacts } from './WorkspaceJobs';
import './preparedPrints.css';

function PreparedRow({ item }: { item: PreparedPrint }) {
  const { t } = useTranslation();
  const client = useQueryClient();
  const [confirm, setConfirm] = useState(false);
  const dismiss = useMutation({
    mutationFn: () => api.dismissPreparedPrint(item.id),
    onSuccess: () => {
      setConfirm(false);
      void client.invalidateQueries({ queryKey: ['prepared-prints'] });
      void client.invalidateQueries({ queryKey: ['workshop-history'] });
    },
  });
  const label = t('workspace.preparedRemove', { name: item.title });
  return <li>
    <PlateThumbnail item={item} />
    <div className="ws-prepared-details">
      <small>{t('queue.plateNumber', { index: item.plate_id })} · {item.revision}</small>
      <b title={item.title}>{item.title}</b>
      <JobFacts seconds={item.seconds} grams={item.grams} material={item.filament} />
      {item.warnings.length > 0 && <span className="ws-prepared-warning" title={item.warnings.join('\n')}>
        <AlertTriangle aria-label={t('common.warning')} /><span>{item.warnings[0]}</span>
        {item.warnings.length > 1 && <span>+{item.warnings.length - 1}</span>}
      </span>}
    </div>
    <PlateLinks item={item} review />
    <button type="button" className="ws-prepared-remove" aria-label={label} title={t('common.dismiss')}
      aria-haspopup="dialog" onClick={() => { dismiss.reset(); setConfirm(true); }}>
      <X aria-hidden />
    </button>
    {confirm && <WorkspaceDialog title={label} close={() => setConfirm(false)} className="ws-prepared-confirm">
      <p>{t('workspace.preparedKeepFile')}</p>
      {dismiss.isError && <p role="alert">{t('workspace.preparedDismissError')}</p>}
      <div className="ws-fan-actions">
        <button type="button" className="ws-action" onClick={() => setConfirm(false)}>{t('common.cancel')}</button>
        <button type="button" className="ws-action ws-primary" disabled={dismiss.isPending}
          onClick={() => dismiss.mutate()}>{t('common.dismiss')}</button>
      </div>
    </WorkspaceDialog>}
  </li>;
}

export function PreparedPrints({ items }: { items: PreparedPrint[] }) {
  return <ul className="ws-prepared-list">
    {items.map(item => <PreparedRow key={item.id} item={item} />)}
  </ul>;
}
