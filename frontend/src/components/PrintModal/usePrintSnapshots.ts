import { useId, useRef } from 'react';
import { useQueries, useQueryClient } from '@tanstack/react-query';
import { api, type InventoryRemainResponse, type PrinterStatus } from '../../api/client';

export interface PrintSnapshot {
  printerId: number;
  status?: PrinterStatus;
  inventory?: InventoryRemainResponse;
  isLoading: boolean;
  isError: boolean;
  isCurrent: () => boolean;
  refresh: () => Promise<void>;
  retry: () => void;
}

/**
 * Freeze the status and inventory used by a personal print while the user reviews
 * its tray choices. One observer per selected printer, shared by every plate,
 * the per-printer editors, the low-filament check and the outgoing mapping.
 */
export function usePrintSnapshots(printerIds: number[] | undefined): PrintSnapshot[] | undefined {
  const dialog = useId();
  const client = useQueryClient();
  const started = useRef(new Set<number>());
  const options = (printerId: number) => ({
    queryKey: ['print-mapping', dialog, printerId],
    // Reading the query signal opts into cancellation when the selection
    // is removed. gcTime alone would reuse an in-flight pair on reselection.
    queryFn: async ({ signal }: { signal: AbortSignal }) => {
      const firstRead = !started.current.has(printerId);
      started.current.add(printerId);
      const [status, inventory] = await Promise.all([
        // Only join PrinterSelector's initial read once. The selector stays
        // mounted across deselection and its old request may still be pending.
        firstRead ? client.fetchQuery({
          queryKey: ['printerStatus', printerId],
          queryFn: () => api.getPrinterStatus(printerId),
          staleTime: 0,
        }) : api.getPrinterStatus(printerId),
        api.getInventoryRemain(printerId),
      ]);
      signal.throwIfAborted();
      return { status, inventory };
    },
    staleTime: Infinity,
    gcTime: 0,
    refetchOnMount: 'always' as const,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    retry: false,
  });
  const queries = useQueries({ queries: printerIds?.map(options) ?? [] });

  return printerIds?.map((printerId, index) => {
    const query = queries[index];
    const snapshot = options(printerId);
    const data = query.isFetchedAfterMount && !query.isError ? query.data : undefined;
    return {
      printerId,
      status: data?.status,
      inventory: data?.inventory,
      isLoading: query.fetchStatus !== 'idle' || (!data && !query.isError),
      isError: query.isError,
      // Query notifications are batched. Guard a form submit in the same event
      // turn as Re-read, before React has committed the disabled button.
      isCurrent: () => {
        const state = client.getQueryState(snapshot.queryKey);
        return !!data && state?.fetchStatus === 'idle' && state.status === 'success' && state.data === data;
      },
      retry: () => void query.refetch(),
      refresh: async () => {
        // Mark the snapshot busy for the MQTT push and settling time as well
        // as both reads. Never send a push on a normal open or automatic retry.
        try {
          await client.fetchQuery({
            ...snapshot,
            staleTime: 0,
            queryFn: async ({ signal }) => {
              await api.refreshPrinterStatus(printerId);
              await new Promise(resolve => setTimeout(resolve, 500));
              signal.throwIfAborted();
              return snapshot.queryFn({ signal });
            },
          });
        } catch {
          // The observer exposes the error and a retry instead of the old data.
        }
      },
    };
  });
}
