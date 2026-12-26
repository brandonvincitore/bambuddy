import type { PreparedPrint } from '../api/client';

const uuid = /^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i;

export function conversationUrl({ environment_id, thread_id }: Pick<PreparedPrint, 'environment_id' | 'thread_id'>): string | null {
  if (!environment_id || !uuid.test(environment_id) || !thread_id || !/^[\w-][\w.:-]{0,255}$/.test(thread_id)) return null;
  return `https://app.t3.codes/threads/${environment_id}/${encodeURIComponent(thread_id)}`;
}

// Use the T3 draft route. No local URLs, job notes, model names or credentials
// travel through the hosted link, and the user can edit the draft before sending.
export function changeRequestUrl(item: PreparedPrint): string | null {
  const thread = conversationUrl(item);
  const { id } = item;
  if (!thread || !uuid.test(id)) return null;
  const url = new URL(thread);
  url.searchParams.set('prompt', `I'd like to revise prepared print ${id}. Keep the existing file and do not queue or start a print. Change requested: `);
  return url.href;
}
