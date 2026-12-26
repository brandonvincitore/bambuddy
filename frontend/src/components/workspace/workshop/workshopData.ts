import type { MakeRequest, PrintAttempt, WorkshopModel } from '../../../api/workshop';
import type { PreparedPrint } from '../../../api/client';
import { parseUTCDate } from '../../../utils/date';

export function sourceLink(value: string | null): URL | null {
  if (!value || !/^https:\/\/[^\s/\\]/i.test(value) || /[\s\\]/.test(value)) return null;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url.password ? url : null;
  } catch {
    return null;
  }
}

// Preserve the actual instructions, including quantity and dimensions. Extract
// the source separately so a share containing a caption works like a paste.
export function draftSource(text: string) {
  const link = text.match(/(?:^|[\s(<])((?:[a-z][a-z\d+.-]*:\/\/|(?:www\.)?makerworld\.com\/|(?:javascript|data):)[^\s<>]*)/i)?.[1];
  if (!link) return undefined;
  const cleaned = link.replace(/[.,;!?)。，]+$/, '');
  return sourceLink(/^(www\.)?makerworld\.com\//i.test(cleaned) ? 'https://' + cleaned : cleaned);
}

export function sharedPrompt(hash: string) {
  if (!hash.startsWith('#make=')) return null;
  const params = new URLSearchParams(hash.slice(1));
  const url = params.get('make')?.trim();
  const text = params.get('text')?.trim();
  return [url && !text?.includes(url) ? url : '', text].filter(Boolean).join('\n');
}

export function canRetry(request: MakeRequest, now: number) {
  const updated = parseUTCDate(request.updated_at);
  return request.status === 'failed' || (['sent', 'working'].includes(request.status) &&
    !!updated && now - updated.getTime() >= 30 * 60_000);
}

export function isOpen(request: MakeRequest) {
  return ['waiting', 'sent', 'working', 'question'].includes(request.status);
}

export function isFinished(attempt: PrintAttempt) {
  return ['completed', 'failed', 'stopped', 'cancelled', 'aborted', 'finished', 'success'].includes(attempt.status.toLowerCase());
}

export function latestResult(models: WorkshopModel[]) {
  let latest: { model: WorkshopModel; attempt: PrintAttempt; time: number } | undefined;
  for (const model of models) {
    for (const attempt of model.attempts) {
      const time = parseUTCDate(attempt.created_at)?.getTime();
      if (isFinished(attempt) && time != null && (!latest || time > latest.time)) latest = { model, attempt, time };
    }
  }
  // Saving a verdict should not turn Home into a backlog of earlier prints.
  return latest?.attempt.feedback ? undefined : latest;
}

export function groupRevisions(models: WorkshopModel[]) {
  const jobs = new Map<string, WorkshopModel[]>();
  for (const model of models) {
    const revisions = jobs.get(model.job_key);
    if (revisions) revisions.push(model);
    else jobs.set(model.job_key, [model]);
  }
  return Array.from(jobs.values());
}

// The history view is a record, never authority to act on an old plate.
export function currentPlate(model: WorkshopModel, active: PreparedPrint[]) {
  return model.state === 'ready' && active.some(p => p.id === model.id &&
    p.printer_id === model.printer_id && p.file_id === model.file_id && p.file_hash === model.file_hash &&
    p.plate_id === model.plate_id && p.revision === model.revision);
}
