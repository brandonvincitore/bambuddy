import { describe, expect, it } from 'vitest';
import type { PreparedPrint } from '../../api/client';
import { changeRequestUrl } from '../../utils/preparedPrint';

const entry: PreparedPrint = {
  id: '567f286e-61d6-4f0e-a421-65ce2665a535', created_at: '2026-12-25T17:24:33Z',
  environment_id: 'd0636a2c-dd85-485e-9ea3-4048882d194f', thread_id: 'mcp:thread-1',
  job_key: 'local-project', title: 'Private prototype', file_id: 9, file_hash: '3'.repeat(64),
  plate_id: 1, printer_id: 1, revision: 'B', source: null, source_file_id: null,
  summary: 'Personal design notes', warnings: [], filament: 'PLA', grams: 42, seconds: 1800, preview: 'model',
};

describe('prepared print change requests', () => {
  it('opens a draft in the exact source conversation without copying project details', () => {
    const url = new URL(changeRequestUrl(entry)!);
    expect(url.origin).toBe('https://app.t3.codes');
    expect(url.pathname).toBe('/threads/' + entry.environment_id + '/mcp%3Athread-1');
    expect(url.searchParams.get('prompt')).toContain(entry.id);
    for (const hidden of [entry.job_key, entry.title, entry.summary!, entry.file_hash]) {
      expect(decodeURIComponent(url.href.replaceAll('+', ' '))).not.toContain(hidden);
    }
  });

  it('does not redirect to a default or invalid conversation', () => {
    for (const thread_id of [null, '..', '/another', 'thread?prompt=bad', 'https://example.com']) {
      expect(changeRequestUrl({ ...entry, thread_id })).toBeNull();
    }
    expect(changeRequestUrl({ ...entry, environment_id: null })).toBeNull();
  });
});
