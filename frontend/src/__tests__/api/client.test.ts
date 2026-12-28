import { describe, it, expect, afterEach, vi } from 'vitest';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { setAuthToken, getAuthToken, api, ApiError, setMediaToken } from '../../api/client';

// Mock sessionStorage (H-5: tokens are stored in sessionStorage, not localStorage)
const sessionStorageMock = {
  store: {} as Record<string, string>,
  getItem: vi.fn((key: string) => sessionStorageMock.store[key] || null),
  setItem: vi.fn((key: string, value: string) => {
    sessionStorageMock.store[key] = value;
  }),
  removeItem: vi.fn((key: string) => {
    delete sessionStorageMock.store[key];
  }),
  clear: vi.fn(() => {
    sessionStorageMock.store = {};
  }),
};

Object.defineProperty(window, 'sessionStorage', {
  value: sessionStorageMock,
});

const server = setupServer();

beforeAll(() => server.listen({ onUnhandledRequest: 'bypass' }));
afterEach(() => {
  server.resetHandlers();
  setAuthToken(null);
  sessionStorageMock.clear();
  sessionStorageMock.setItem.mockClear();
  sessionStorageMock.removeItem.mockClear();
  vi.mocked(localStorage.setItem).mockClear();
  vi.mocked(localStorage.removeItem).mockClear();
});
afterAll(() => server.close());

describe('Auth Token Management', () => {
  it('setAuthToken stores token in sessionStorage', () => {
    setAuthToken('test-token-123');
    expect(sessionStorageMock.setItem).toHaveBeenCalledWith('auth_token', 'test-token-123');
    expect(getAuthToken()).toBe('test-token-123');
  });

  it('setAuthToken removes token from sessionStorage when null', () => {
    setAuthToken('test-token-123');
    setAuthToken(null);
    expect(sessionStorageMock.removeItem).toHaveBeenCalledWith('auth_token');
    expect(getAuthToken()).toBeNull();
  });

  it("setAuthToken('persistent') writes to both sessionStorage and localStorage", () => {
    setAuthToken('persist-token', 'persistent');
    expect(sessionStorageMock.setItem).toHaveBeenCalledWith('auth_token', 'persist-token');
    expect(vi.mocked(localStorage.setItem)).toHaveBeenCalledWith('auth_token', 'persist-token');
    expect(getAuthToken()).toBe('persist-token');
  });

  it("setAuthToken('session') writes only to sessionStorage, not localStorage", () => {
    setAuthToken('session-token', 'session');
    expect(sessionStorageMock.setItem).toHaveBeenCalledWith('auth_token', 'session-token');
    expect(vi.mocked(localStorage.setItem)).not.toHaveBeenCalledWith('auth_token', expect.any(String));
  });

  it('setAuthToken(null) removes from both storages regardless of previous persistence', () => {
    setAuthToken('some-token', 'persistent');
    setAuthToken(null);
    expect(sessionStorageMock.removeItem).toHaveBeenCalledWith('auth_token');
    expect(vi.mocked(localStorage.removeItem)).toHaveBeenCalledWith('auth_token');
    expect(getAuthToken()).toBeNull();
  });

  it('setAuthToken keeps in-memory token when sessionStorage throws', () => {
    sessionStorageMock.setItem.mockImplementationOnce(() => {
      throw new DOMException('QuotaExceededError');
    });
    expect(() => setAuthToken('fallback-token')).not.toThrow();
    expect(getAuthToken()).toBe('fallback-token');
  });

  it('setAuthToken(null) removes from sessionStorage even when localStorage.removeItem throws', () => {
    setAuthToken('some-token', 'persistent');
    vi.mocked(localStorage.removeItem).mockImplementationOnce(() => {
      throw new DOMException('SecurityError');
    });
    // Must not throw — localStorage failure must not abort the sessionStorage removal
    expect(() => setAuthToken(null)).not.toThrow();
    expect(sessionStorageMock.removeItem).toHaveBeenCalledWith('auth_token');
    expect(getAuthToken()).toBeNull();
  });

  it('setAuthToken(null) removes from localStorage even when sessionStorage.removeItem throws', () => {
    setAuthToken('some-token', 'persistent');
    sessionStorageMock.removeItem.mockImplementationOnce(() => {
      throw new DOMException('SecurityError');
    });
    // Must not throw — sessionStorage failure must not abort the localStorage removal
    expect(() => setAuthToken(null)).not.toThrow();
    expect(vi.mocked(localStorage.removeItem)).toHaveBeenCalledWith('auth_token');
    expect(getAuthToken()).toBeNull();
  });
});

describe('API Client Auth Header', () => {
  it('ignores a delayed 401 for a replaced session', async () => {
    let release!: () => void;
    const blocked = new Promise<void>(resolve => { release = resolve; });
    const expired = vi.fn();
    window.addEventListener('auth:expired', expired);
    server.use(http.get('/api/v1/settings/spoolman', async () => {
      await blocked;
      return HttpResponse.json({ detail: 'Invalid browser session' }, { status: 401 });
    }));
    try {
      setAuthToken('browser.old');
      const old = api.getSpoolmanSettings();
      setAuthToken('browser.new');
      release();
      await expect(old).rejects.toMatchObject({ status: 401 });
      expect(getAuthToken()).toBe('browser.new');
      expect(expired).not.toHaveBeenCalled();
    } finally {
      window.removeEventListener('auth:expired', expired);
    }
  });

  it('does not remove a different saved key on expiry', async () => {
    setAuthToken('expired-token');
    vi.mocked(localStorage.getItem).mockReturnValueOnce('bb_newer');
    vi.mocked(localStorage.removeItem).mockClear();
    server.use(http.get('/api/v1/settings/spoolman', () =>
      HttpResponse.json({ detail: 'Token has expired' }, { status: 401 })
    ));
    await expect(api.getSpoolmanSettings()).rejects.toMatchObject({ status: 401 });
    expect(getAuthToken()).toBeNull();
    expect(localStorage.removeItem).not.toHaveBeenCalledWith('auth_token');
  });

  it('includes Authorization header when token is set', async () => {
    let capturedHeaders: Headers | null = null;

    server.use(
      http.get('/api/v1/settings/spoolman', ({ request }) => {
        capturedHeaders = request.headers;
        return HttpResponse.json({
          spoolman_enabled: 'false',
          spoolman_url: '',
          spoolman_sync_mode: 'auto',
        });
      })
    );

    setAuthToken('test-jwt-token');
    await api.getSpoolmanSettings();

    expect(capturedHeaders).not.toBeNull();
    expect(capturedHeaders!.get('Authorization')).toBe('Bearer test-jwt-token');
  });

  it('does not include Authorization header when token is not set', async () => {
    let capturedHeaders: Headers | null = null;

    server.use(
      http.get('/api/v1/settings/spoolman', ({ request }) => {
        capturedHeaders = request.headers;
        return HttpResponse.json({
          spoolman_enabled: 'false',
          spoolman_url: '',
          spoolman_sync_mode: 'auto',
        });
      })
    );

    setAuthToken(null);
    await api.getSpoolmanSettings();

    expect(capturedHeaders).not.toBeNull();
    expect(capturedHeaders!.get('Authorization')).toBeNull();
  });

  it('clears token on 401 with invalid token message', async () => {
    server.use(
      http.get('/api/v1/settings/spoolman', () => {
        return HttpResponse.json(
          { detail: 'Could not validate credentials' },
          { status: 401 }
        );
      })
    );

    setAuthToken('expired-token');
    expect(getAuthToken()).toBe('expired-token');

    await expect(api.getSpoolmanSettings()).rejects.toMatchObject({
      status: 401,
      message: 'Could not validate credentials',
    });

    expect(getAuthToken()).toBeNull();
    expect(sessionStorageMock.removeItem).toHaveBeenCalledWith('auth_token');
  });

  it('does not clear token on 401 with generic auth error', async () => {
    server.use(
      http.get('/api/v1/settings/spoolman', () => {
        return HttpResponse.json(
          { detail: 'Authentication required' },
          { status: 401 }
        );
      })
    );

    setAuthToken('valid-token');
    expect(getAuthToken()).toBe('valid-token');

    await expect(api.getSpoolmanSettings()).rejects.toMatchObject({
      status: 401,
      message: 'Authentication required',
    });

    // Token should NOT be cleared for generic auth errors (might be timing issue)
    expect(getAuthToken()).toBe('valid-token');
  });

  it("dispatches 'auth:expired' event on 401 with invalid token message (#1698)", async () => {
    server.use(
      http.get('/api/v1/settings/spoolman', () => {
        return HttpResponse.json(
          { detail: 'Token has expired' },
          { status: 401 }
        );
      })
    );

    setAuthToken('expired-token');
    const listener = vi.fn();
    window.addEventListener('auth:expired', listener);

    try {
      await expect(api.getSpoolmanSettings()).rejects.toMatchObject({
        status: 401,
        message: 'Token has expired',
      });
      expect(listener).toHaveBeenCalledTimes(1);
    } finally {
      window.removeEventListener('auth:expired', listener);
    }
  });

  it("does not dispatch 'auth:expired' on 401 with generic auth error (#1698)", async () => {
    server.use(
      http.get('/api/v1/settings/spoolman', () => {
        return HttpResponse.json(
          { detail: 'Authentication required' },
          { status: 401 }
        );
      })
    );

    setAuthToken('valid-token');
    const listener = vi.fn();
    window.addEventListener('auth:expired', listener);

    try {
      await expect(api.getSpoolmanSettings()).rejects.toMatchObject({
        status: 401,
        message: 'Authentication required',
      });
      expect(listener).not.toHaveBeenCalled();
    } finally {
      window.removeEventListener('auth:expired', listener);
    }
  });
});

describe('Slicer download URLs', () => {
  it('keeps uppercase 3MF extensions in archive handoff URLs', () => {
    const filename = 'folder/Model?#.3MF';
    expect(api.getArchiveForSlicer(7, filename)).toBe('/api/v1/archives/7/file/folder_Model__.3MF');
    expect(api.getArchiveSlicerDownloadUrl(7, 'token', filename)).toBe('/api/v1/archives/7/dl/token/folder_Model__.3MF');
    expect(api.getSource3mfForSlicer(7, filename)).toBe('/api/v1/archives/7/source/folder_Model__.3MF');
    expect(api.getSourceSlicerDownloadUrl(7, 'token', filename)).toBe('/api/v1/archives/7/source-dl/token/folder_Model__.3MF');
  });

  it('keeps library slicer URLs ending in .3mf when the display name has no extension', () => {
    const path = api.getLibrarySlicerDownloadUrl(12, 'token-abc', 'Mecha Mewtwo No AMS Multi Color Parted Statue');

    expect(path).toBe(
      '/api/v1/library/files/12/dl/token-abc/Mecha%20Mewtwo%20No%20AMS%20Multi%20Color%20Parted%20Statue.3mf'
    );
  });

  it('sanitizes library slicer URL filenames before encoding them', () => {
    const path = api.getLibrarySlicerDownloadUrl(12, 'token-abc', 'folder/model?bad#name.3mf');

    expect(path).toBe('/api/v1/library/files/12/dl/token-abc/folder_model_bad_name.3mf');
  });

  it('keeps an STL or STEP extension instead of adding .3mf (#3849)', () => {
    expect(api.getLibrarySlicerDownloadUrl(12, 'token-abc', 'bracket.stl', 'stl')).toBe(
      '/api/v1/library/files/12/dl/token-abc/bracket.stl'
    );
    expect(api.getLibrarySlicerDownloadUrl(12, 'token-abc', 'Housing.STEP', 'step')).toBe(
      '/api/v1/library/files/12/dl/token-abc/Housing.STEP'
    );
    // Without a type, a name the slicer can already read is left alone.
    expect(api.getLibrarySlicerDownloadUrl(12, 'token-abc', 'bracket.stl')).toBe(
      '/api/v1/library/files/12/dl/token-abc/bracket.stl'
    );
  });

  it("gives a display name without an extension the file's own type (#3849)", () => {
    expect(api.getLibrarySlicerDownloadUrl(12, 'token-abc', 'Bracket v2', 'stl')).toBe(
      '/api/v1/library/files/12/dl/token-abc/Bracket%20v2.stl'
    );
    expect(api.getLibrarySlicerDownloadUrl(12, 'token-abc', 'Statue', '3mf')).toBe(
      '/api/v1/library/files/12/dl/token-abc/Statue.3mf'
    );
  });
});

describe('FormData requests include auth header', () => {
  it('importProjectFile posts file data with bearer authorization and default fetch options', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(Response.json({}));
    try {
      setAuthToken('test-token');
      const file = new File(['test content'], 'test.zip', { type: 'application/zip' });
      await api.importProjectFile(file);

      const [url, init] = fetchMock.mock.calls[0];
      expect(url).toBe('/api/v1/projects/import/file');
      expect(init).toEqual({
        method: 'POST',
        headers: { Authorization: 'Bearer test-token' },
        body: expect.any(FormData),
      });
      expect((init?.body as FormData).get('file')).toBe(file);
    } finally {
      fetchMock.mockRestore();
    }
  });

  it('uploadArchivesBulk posts repeated files fields and keeps the printer scope', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(Response.json({ uploaded: 2 }));
    try {
      const files = ['first.3mf', 'second.3mf'].map(name => new File(['payload'], name));

      await expect(api.uploadArchivesBulk(files, 12)).resolves.toEqual({ uploaded: 2 });

      const [url, init] = fetchMock.mock.calls[0];
      expect(url).toBe('/api/v1/archives/upload-bulk?printer_id=12');
      expect(Array.from((init?.body as FormData).entries())).toEqual([
        ['files', files[0]],
        ['files', files[1]],
      ]);
    } finally {
      fetchMock.mockRestore();
    }
  });
});

describe('File exports', () => {
  it('keeps the basic filename for archive exports', async () => {
    server.use(http.get('/api/v1/archives/export', () => new HttpResponse('name\nmodel', {
      headers: { 'Content-Disposition': "attachment; filename=\"archives.csv\"; filename*=UTF-8''export.csv" },
    })));

    const { filename } = await api.exportArchives();

    expect(filename).toBe('archives.csv');
  });

  it('exportProjectZip sends Authorization and prefers the encoded filename', async () => {
    let capturedHeaders: Headers | null = null;

    server.use(
      http.get('/api/v1/projects/:projectId/export', ({ request }) => {
        capturedHeaders = request.headers;
        const zipContent = new Uint8Array([0x50, 0x4b, 0x03, 0x04]); // ZIP magic bytes
        return new HttpResponse(zipContent, {
          status: 200,
          headers: {
            'Content-Type': 'application/zip',
            'Content-Disposition': "attachment; filename=project.zip; filename*=UTF-8''project%20name.zip",
          },
        });
      })
    );

    setAuthToken('test-token');
    const { blob, filename } = await api.exportProjectZip(1);

    expect(filename).toBe('project name.zip');
    expect(blob.size).toBe(4);
    expect(capturedHeaders).not.toBeNull();
    expect(capturedHeaders!.get('Authorization')).toBe('Bearer test-token');
  });
});

describe('Printer control endpoints', () => {
  it('refreshPrinterStatus POSTs to /printers/:id/refresh-status', async () => {
    let calledUrl: string | null = null;
    let calledMethod: string | null = null;
    server.use(
      http.post('/api/v1/printers/:id/refresh-status', ({ request, params }) => {
        calledUrl = `/printers/${params.id}/refresh-status`;
        calledMethod = request.method;
        return HttpResponse.json({ status: 'ok' });
      }),
    );

    const result = await api.refreshPrinterStatus(7);
    expect(calledMethod).toBe('POST');
    expect(calledUrl).toBe('/printers/7/refresh-status');
    expect(result).toEqual({ status: 'ok' });
  });

  it('setAirductMode passes mode in query string', async () => {
    let capturedUrl = '';
    server.use(
      http.post('/api/v1/printers/:id/airduct-mode', ({ request }) => {
        capturedUrl = request.url;
        return HttpResponse.json({ success: true, message: 'ok' });
      }),
    );

    await api.setAirductMode(3, 'cooling');
    expect(capturedUrl).toContain('mode=cooling');

    await api.setAirductMode(3, 'heating');
    expect(capturedUrl).toContain('mode=heating');
  });
});

// #1155 — `<img src>` can't carry an `Authorization: Bearer …` header, so the
// project cover-image URL must use the same query-token pattern as
// /archives/{id}/thumbnail. A regression where the token wrapper is removed
// would break the modal preview AND the card thumbnail when auth is enabled.
// The token became the media token in #3025; the requirement is unchanged.
describe('Project cover image URL (#1155)', () => {
  afterEach(() => {
    setMediaToken(null);
  });

  it('appends the media token query string when one is set', () => {
    setMediaToken('abc123');
    const url = api.getProjectCoverImageUrl(42);
    expect(url).toContain('/projects/42/cover-image');
    expect(url).toContain('token=abc123');
  });

  it('returns the bare URL when no media token is set', () => {
    setMediaToken(null);
    const url = api.getProjectCoverImageUrl(42);
    expect(url).toContain('/projects/42/cover-image');
    expect(url).not.toContain('token=');
  });

  it('URL-encodes a token containing query-string-unsafe characters', () => {
    setMediaToken('a&b=c');
    const url = api.getProjectCoverImageUrl(7);
    // Decoded back, the token must round-trip exactly.
    const params = new URL(url, 'http://x').searchParams;
    expect(params.get('token')).toBe('a&b=c');
  });

  // #3025 — the cache-buster has to go on before the token does. Callers used
  // to append their own `?v=` to a URL that already ended in `?token=…`, so the
  // second `?` landed inside the token value and the image 401'd.
  it('keeps the token intact when a cache-busting version is requested', () => {
    setMediaToken('abc123');
    const params = new URL(api.getProjectCoverImageUrl(42, 'v9'), 'http://x').searchParams;
    expect(params.get('token')).toBe('abc123');
    expect(params.get('v')).toBe('v9');
  });
});

describe('Archive attachment uploads', () => {
  it.each([
    ['source', api.uploadSource3mf],
    ['f3d', api.uploadF3d],
  ] as const)('shows the backup conflict when uploading %s', async (route, upload) => {
    let contentType: string | null = null;
    server.use(
      http.post(`/api/v1/archives/17/${route}`, ({ request }) => {
        contentType = request.headers.get('Content-Type');
        return HttpResponse.json(
          { detail: { code: 'backup_running', message: 'A backup is already running' } },
          { status: 409 },
        );
      }),
    );

    const result = upload(17, new File(['test'], 'model.' + route));
    await expect(result).rejects.toBeInstanceOf(ApiError);
    await expect(result).rejects.toMatchObject({
      message: 'A backup is already running',
      status: 409,
      code: 'backup_running',
      detail: { code: 'backup_running', message: 'A backup is already running' },
    });
    expect(contentType).toMatch(/^multipart\/form-data; boundary=/);
  });
});
