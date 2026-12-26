import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { Pause } from 'lucide-react';
import { api, type Printer } from '../../api/client';
import { formatDuration } from '../../utils/date';

// On other pages, listen to the selected printer's existing WebSocket-backed
// query. Never poll a fleet just to decorate the navigation.
export function WorkspaceStatus({ printer }: { printer: Printer }) {
  const { t } = useTranslation();
  const { data, isError } = useQuery({
    queryKey: ['printerStatus', printer.id],
    queryFn: () => api.getPrinterStatus(printer.id),
    staleTime: 30000,
    // Fall back to a single fresh reading if socket messages stop arriving.
    refetchInterval: 60000,
  });
  if (isError || !data?.connected || (data.state !== 'RUNNING' && data.state !== 'PAUSE')) return <span id="ws-home-status" hidden />;
  const paused = data.state === 'PAUSE';
  const percent = data.progress == null ? null : Math.round(Math.min(100, Math.max(0, data.progress)));
  if (!paused && percent == null) return <span id="ws-home-status" hidden />;
  const state = paused ? t('printers.status.paused') : percent + '%';
  const time = data.remaining_time != null && data.remaining_time > 0
    ? t('workspace.left', { value: formatDuration(data.remaining_time * 60) }) : undefined;
  const title = [printer.name, data.subtask_name || data.current_print, state, time].filter(Boolean).join(' · ');
  return <span className="ws-status" data-paused={paused} title={title}>
    <span id="ws-home-status" className="sr-only">{title}</span>
    <span aria-hidden>{paused ? <Pause /> : state}</span>
  </span>;
}
