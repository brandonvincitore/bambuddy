import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { runInNewContext } from 'node:vm';
import { describe, expect, it, vi } from 'vitest';
import { sharedPrompt } from '../../components/workspace/workshop/workshopData';

const worker = readFileSync(resolve(__dirname, '../../../public/sw.js'), 'utf8');
const share = JSON.parse(readFileSync(resolve(__dirname, '../../../workshop-share.json'), 'utf8'));

function dispatch(path: string) {
  const self = Object.assign(new EventTarget(), { location: new URL('https://bambuddy.test') });
  const fetch = vi.fn();
  const respondWith = vi.fn();
  runInNewContext(worker, { self, URL, URLSearchParams, fetch, Response });
  const request = {
    url: new URL(path, self.location).href, mode: 'navigate', method: share.method,
    formData: async () => new URLSearchParams({ [share.params.url]: 'https://makerworld.com/en/models/87?x=1&y=2',
      [share.params.text]: 'Five in blue + one gray' }),
  };
  self.dispatchEvent(Object.assign(new Event('fetch'), { request, respondWith }));
  return { fetch, respondWith };
}

describe('Mobile Make share target', () => {
  it('leaves the share target out of the default app manifest', () => {
    const manifest = JSON.parse(readFileSync(resolve(__dirname, '../../../public/manifest.json'), 'utf8'));
    expect(manifest).not.toHaveProperty('share_target');
  });

  it('keeps text in a local fragment and performs no network request', async () => {
    const { fetch, respondWith } = dispatch(share.action);
    const response = await respondWith.mock.calls[0][0] as Response;
    const url = new URL(response.headers.get('location')!);
    expect(response.status).toBe(303);
    expect(url.origin + url.pathname + url.search).toBe('https://bambuddy.test/');
    expect(sharedPrompt(url.hash)).toBe('https://makerworld.com/en/models/87?x=1&y=2\nFive in blue + one gray');
    expect(fetch).not.toHaveBeenCalled();
  });

  it('leaves other POSTs and other origins alone', () => {
    expect(dispatch('/api/v1/library/workshop/requests').respondWith).not.toHaveBeenCalled();
    expect(dispatch('https://other.test' + share.action).respondWith).not.toHaveBeenCalled();
  });
});
