import { describe, it, expect } from 'vitest';
import { http, HttpResponse } from 'msw';
import { api } from '../../api/client';
import { server } from '../mocks/server';

describe('GitHub Backup API client', () => {
  it('preserves an unconfigured null and returns the saved configuration', async () => {
    const config = { repository_url: 'https://github.com/test/repo', has_token: true };
    server.use(
      http.get('*/api/v1/github-backup/config', () => HttpResponse.json(null), { once: true }),
      http.get('*/api/v1/github-backup/config', () => HttpResponse.json(config)),
    );

    await expect(api.getGitHubBackupConfig()).resolves.toBeNull();
    await expect(api.getGitHubBackupConfig()).resolves.toEqual(config);
  });

  it('reads status separately from the backup configuration', async () => {
    const status = { configured: false, enabled: false, is_running: false };
    server.use(http.get('*/api/v1/github-backup/status', () => HttpResponse.json(status)));

    await expect(api.getGitHubBackupStatus()).resolves.toEqual(status);
  });

  it('sends the default and requested history limits and decodes empty and populated results', async () => {
    const log = { id: 1, status: 'success', commit_sha: 'abc123' };
    const limits: (string | null)[] = [];
    server.use(http.get('*/api/v1/github-backup/logs', ({ request }) => {
      const limit = new URL(request.url).searchParams.get('limit');
      limits.push(limit);
      return HttpResponse.json(limit === '1' ? [log] : []);
    }));

    await expect(api.getGitHubBackupLogs()).resolves.toEqual([]);
    await expect(api.getGitHubBackupLogs(1)).resolves.toEqual([log]);
    expect(limits).toEqual(['50', '1']);
  });

  it('rejects a backup run with the server status and detail when no config exists', async () => {
    server.use(http.post('*/api/v1/github-backup/run', () =>
      HttpResponse.json({ detail: 'No configuration found' }, { status: 404 }),
    ));

    await expect(api.triggerGitHubBackup()).rejects.toMatchObject({
      status: 404,
      message: 'No configuration found',
    });
  });

  it('sends connection credentials only in the body and returns the result', async () => {
    const result = { success: true, message: 'ok', is_private: true };
    const seen: { url: string; body: unknown }[] = [];
    server.use(http.post('*/api/v1/github-backup/test', async ({ request }) => {
      seen.push({ url: request.url, body: await request.json() });
      return HttpResponse.json(result);
    }));

    await expect(api.testGitHubConnection('https://github.com/test/backup-repo', 'ghp_typed_value', 'gitea'))
      .resolves.toEqual(result);

    expect(seen).toHaveLength(1);
    expect(seen[0].url).not.toContain('ghp_typed_value');
    expect(new URL(seen[0].url).search).toBe('');
    expect(seen[0].body).toEqual({
      repo_url: 'https://github.com/test/backup-repo',
      token: 'ghp_typed_value',
      provider: 'gitea',
    });
  });

  it('returns a failed connection result delivered with a successful HTTP response', async () => {
    const result = { success: false, message: 'Authentication failed', repo_name: null, default_branch: null };
    server.use(http.post('*/api/v1/github-backup/test', () => HttpResponse.json(result)));

    await expect(api.testGitHubConnection('https://github.com/test/repo', 'invalid')).resolves.toEqual(result);
  });
});
