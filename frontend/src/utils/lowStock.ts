import type { InventorySpool } from '../api/client';

// Compare the unrounded fraction, including for refills and sample spools.
// An unknown capacity cannot establish that a spool is running low.
export function isLowStock(spool: Pick<InventorySpool, 'label_weight' | 'weight_used' | 'low_stock_threshold_pct'>, threshold: number) {
  if (!(spool.label_weight > 0) || !Number.isFinite(spool.weight_used)) return false;
  const remaining = Math.max(0, spool.label_weight - spool.weight_used);
  return remaining / spool.label_weight * 100 < (spool.low_stock_threshold_pct ?? threshold);
}
