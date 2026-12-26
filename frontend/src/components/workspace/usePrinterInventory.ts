import { useQuery } from '@tanstack/react-query';
import { api } from '../../api/client';

export function usePrinterInventory(printerId: number) {
  return useQuery({
    queryKey: ['printer-inventory-remain', printerId],
    queryFn: () => api.getInventoryRemain(printerId),
    // An assignment can change in the inventory view just before returning home.
    refetchOnMount: 'always', staleTime: 30000, refetchInterval: 60000,
  });
}
