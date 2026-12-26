import { describe, expect, it } from 'vitest';
import type { MakeRequest, PrintAttempt, WorkshopModel } from '../../api/workshop';
import { canRetry, currentPlate, draftSource, groupRevisions, latestResult, sharedPrompt,
  sourceLink } from '../../components/workspace/workshop/workshopData';

const time = '2026-12-24T23:30:00';
const item = { id: 'A', job_key: 'stable', plate_id: 3, printer_id: 1, file_hash: 'a', revision: 'v2',
  file_id: 5, state: 'ready', attempts: [] } as unknown as WorkshopModel;

describe('Make drafts', () => {
  it('keeps descriptions optional for pasted links and treats ordinary ideas as text', () => {
    expect(draftSource('A bracket for a 15 mm rail')).toBeUndefined();
    expect(draftSource('makerworld.com/en/models/1')?.href).toBe('https://makerworld.com/en/models/1');
    expect(draftSource('Use https://example.com/a?b=3&c=2. Five in PLA')?.href).toBe('https://example.com/a?b=3&c=2');
    expect(sharedPrompt('#make=&text=Blue+hinges')).toBe('Blue hinges');
    expect(sharedPrompt('#make=https%3A%2F%2Fexample.com&text=Try+https%3A%2F%2Fexample.com')).toBe('Try https://example.com');
    expect(sharedPrompt('#printer-card-1')).toBeNull();
    expect(sharedPrompt('#oidc_token=x')).toBeNull();
  });
  it.each(['http://example.com', 'javascript:alert(1)', 'file:///tmp/model', 'https://me:secret@site.test',
    'https://', 'https://example.com\\malformed'])('never creates a source link from %s', value => {
    expect(sourceLink(value)).toBeNull();
    expect(draftSource(value)).toBeNull();
  });
});

describe('Workshop history', () => {
  it.each(['working', 'sent'])('offers a retry only after 30 minutes in %s', status => {
    const request = { status, updated_at: time } as MakeRequest;
    const deadline = Date.parse('2026-12-25T00:00:00Z');
    expect(canRetry(request, deadline - 1)).toBe(false);
    expect(canRetry(request, deadline)).toBe(true);
    expect(canRetry({ ...request, status: 'waiting' }, deadline)).toBe(false);
    expect(canRetry({ ...request, status: 'question' }, deadline)).toBe(false);
    expect(canRetry({ ...request, status: 'failed' }, deadline - 1)).toBe(true);
  });

  it('requires a current selection with the original file, revision, plate, printer and hash', () => {
    expect(currentPlate(item, [item])).toBe(true);
    for (const change of [{ printer_id: 3 }, { file_id: 99 }, { plate_id: 2 }, { revision: 'v1' }, { id: 'B' }, { file_hash: 'b' }]) {
      expect(currentPlate(item, [{ ...item, ...change }])).toBe(false);
    }
    expect(currentPlate({ ...item, state: 'superseded' }, [item])).toBe(false);
    expect(currentPlate({ ...item, state: 'submitted' }, [item])).toBe(false);
    expect(currentPlate({ ...item, state: 'dismissed' }, [item])).toBe(false);
  });

  it('groups by job key and chooses the latest finished attempt across revisions, skipping older backlogs', () => {
    const attempt = { status: 'aborted', created_at: time, feedback: null } as PrintAttempt;
    const newest = { ...item, attempts: [{ ...attempt, status: 'printing' }] };
    const other = { ...item, id: 'B', job_key: 'unrelated', attempts: [{ ...attempt, created_at: '2026-12-23T00:00:00Z' }] };
    const older = { ...item, id: 'C', revision: 'v1', attempts: [attempt] };
    expect(groupRevisions([newest, other, older])).toEqual([[newest, older], [other]]);
    expect(latestResult([newest, other, older])?.attempt).toBe(attempt);
    attempt.feedback = { rating: 'issues', notes: 'Broke', updated_at: time };
    expect(latestResult([newest, other, older])).toBeUndefined();
  });
});
