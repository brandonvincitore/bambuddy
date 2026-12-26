import { AlertTriangle, ArrowUpRight, Box } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { PreparedPrint } from '../../api/client';
import { formatDuration } from '../../utils/date';
import { changeRequestUrl } from '../../utils/preparedPrint';

export function PreparedSummary({ item, preview }: { item: PreparedPrint; preview: () => void }) {
  const { t } = useTranslation();
  const changeUrl = changeRequestUrl(item);
  const estimates = [
    item.seconds != null && formatDuration(item.seconds),
    item.grams != null && `${item.grams.toLocaleString(undefined, { maximumFractionDigits: 2 })} g`,
    item.filament,
  ].filter(Boolean).join(' · ');

  return <section className="prepared-summary">
    <div className="prepared-line">
      <b>{item.revision}</b>
      <span>{t('printModal.plateN', { n: item.plate_id })}</span>
      <span>#{item.file_id}</span>
    </div>
    {item.summary && <p>{item.summary}</p>}
    {estimates && <p className="prepared-facts">{t('preparedReview.atPreparation')} · {estimates}</p>}
    {item.warnings.length > 0 && <ul className="prepared-warnings">
      {item.warnings.map((warning, i) => <li key={i}><AlertTriangle size={15} aria-hidden />{warning}</li>)}
    </ul>}
    <div className="prepared-line">
      <button type="button" aria-haspopup="dialog" onClick={preview}>
        <Box size={16} aria-hidden />{t('printers.printPreview')}
      </button>
      {changeUrl && <a href={changeUrl} target="_blank" rel="noreferrer">
        {t('workspace.preparedChanges')}<ArrowUpRight size={16} aria-hidden />
      </a>}
    </div>
  </section>;
}
