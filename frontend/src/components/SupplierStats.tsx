import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { AlertTriangle, Loader2 } from 'lucide-react';
import { api } from '../api/client';
import { InventoryStatsTable } from './MaterialNumberStats';

// Consumption, cost and stock grouped by the purchase-source supplier
// (#2988) — "how much did we run through supplier X" straight from the
// recorded usage history, archived spools included.

interface SupplierStatsProps {
  currency: string;
  // The dashboard timeframe, the same one every other widget on that page
  // honours. It scopes consumption and cost; stock is point-in-time.
  dateFrom?: string;
  dateTo?: string;
}

export function SupplierStats({ currency, dateFrom, dateTo }: SupplierStatsProps) {
  const { t } = useTranslation();
  const { data, isLoading, isError } = useQuery({
    queryKey: ['supplier-stats', dateFrom ?? 'all', dateTo ?? 'all'],
    queryFn: () => api.getSupplierStats(dateFrom, dateTo),
  });

  if (isLoading) {
    return (
      <div className="flex items-center justify-center py-8">
        <Loader2 className="w-6 h-6 text-bambu-green animate-spin" />
      </div>
    );
  }

  // A failed request is not an empty inventory: reporting a 403 or a 500 as
  // "you have not assigned any" tells the user they have not done something
  // they have.
  if (isError) {
    return (
      <p className="flex items-center gap-2 text-sm text-red-400 py-4">
        <AlertTriangle className="w-4 h-4" />
        {t('stats.suppliers.error')}
      </p>
    );
  }

  if (!data || data.length === 0) {
    return <p className="text-sm text-bambu-gray py-4">{t('stats.suppliers.empty')}</p>;
  }

  return (
    <InventoryStatsTable
      rows={data.map(row => ({ ...row, id: row.supplier_id, name: row.supplier_name }))}
      currency={currency}
      labels={{
        name: t('stats.suppliers.supplier'),
        spools: t('stats.suppliers.spools'),
        remaining: t('stats.suppliers.remaining'),
        consumed: t('stats.suppliers.consumed'),
        cost: t('stats.suppliers.cost'),
      }}
    />
  );
}
