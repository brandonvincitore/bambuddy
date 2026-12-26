import type { PrinterStatus } from '../../api/client';

// A confirmation is for the watched job in its current state. Resolve the
// best identity available for both queued jobs and ones sent by a slicer.
// Do not include progress, temperatures or any other fast-changing readings.
export function printSession(status?: PrinterStatus) {
  if (!status?.connected || (status.state !== 'RUNNING' && status.state !== 'PAUSE')) return null;
  return JSON.stringify([status.state, status.current_archive_id, status.current_plate_id,
    status.gcode_file, status.current_print]);
}
