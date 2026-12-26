import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '../utils';
import userEvent from '@testing-library/user-event';
import { Outlet, Route, Routes } from 'react-router-dom';
import { http, HttpResponse } from 'msw';
import { server } from '../mocks/server';
import { FileManagerPage } from '../../pages/FileManagerPage';
import { setAuthToken } from '../../api/client';

vi.mock('../../components/ModelViewerModal', () => ({
  ModelViewerModal: ({ title }: { title: string }) => <div role="dialog">{title}</div>,
}));
vi.mock('../../components/FinishedModelPreview', () => ({
  FinishedModelPreview: ({ id, source }: { id: number; source: string }) => <div role="dialog">{source} {id}</div>,
}));
vi.mock('../../components/PrintModal', () => ({
  PrintModal: ({ libraryFileId }: { libraryFileId: number }) => <div role="dialog">Print job {libraryFileId}</div>,
}));

const source = {
  id: 1, filename: 'Bracket.stl', file_type: 'stl', file_size: 16384,
  created_at: '2026-01-05T00:00:00Z', print_count: 0, folder_id: null, tags: [],
};
const files = [
  source,
  { ...source, id: 2, filename: 'Spacers.3mf', file_type: 'gcode.3mf', print_count: 2,
    created_at: '2026-01-01T00:00:00Z', fs_modified_at: '2026-01-08T00:00:00Z', filament_used_grams: 42 },
  { ...source, id: 3, filename: 'Cover.gcode.3mf', file_type: '3mf', print_count: 5, created_at: '2026-01-06T00:00:00Z' },
  { ...source, id: 4, filename: 'Assembly.3mf', file_type: '3mf', print_count: 1, created_at: '2026-01-02T00:00:00Z' },
];

function mountLibrary() {
  return render(
    <Routes>
      <Route element={<Outlet context={{ active: true, visible: ['files', 'archives'] }} />}>
        <Route path="*" element={<FileManagerPage />} />
      </Route>
    </Routes>,
  );
}

const names = () => screen.getAllByRole('heading', { level: 3 }).map(node => node.textContent);

beforeEach(() => {
  vi.mocked(localStorage.getItem).mockReturnValue(null);
  server.use(
    http.get('/api/v1/library/folders', () => HttpResponse.json([])),
    http.get('/api/v1/library/files', () => HttpResponse.json(files)),
    http.get('/api/v1/library/stats', () => HttpResponse.json({
      total_files: 4, total_folders: 0, total_size_bytes: 65536, disk_free_bytes: 8e10, disk_total_bytes: 1e11,
    })),
  );
});

describe('Workspace file manager', () => {
  it.each([
    ['Spacers.3mf', 'library 2'],
    ['Cover.gcode.3mf', 'library 3'],
    ['Assembly.3mf', 'Assembly.3mf'],
    ['Bracket.stl', 'Bracket.stl'],
  ])('opens the right preview by tapping the model without selecting %s', async (filename, expected) => {
    const user = userEvent.setup();
    mountLibrary();
    const thumbnail = await screen.findByRole('button', { name: `3D Preview ${filename}` });
    expect(screen.queryByRole('dialog')).toBeNull();
    await user.click(thumbnail);
    expect(await screen.findByRole('dialog')).toHaveTextContent(expected);
    expect(screen.getByRole('checkbox', { name: `Select ${filename}` })).not.toBeChecked();
  });

  it('routes the compact list preview button to a finished model with the file still selected', async () => {
    const user = userEvent.setup();
    mountLibrary();
    await user.click(await screen.findByTitle('List view'));
    const checkbox = await screen.findByRole('checkbox', { name: 'Select Spacers.3mf' });
    await user.click(checkbox);
    await user.click(screen.getByRole('button', { name: 'Preview Spacers.3mf' }));
    expect(screen.getByRole('dialog')).toHaveTextContent('library 2');
    expect(checkbox).toBeChecked();
  });

  it('puts recent files first, discloses storage and remembers a different order', async () => {
    const user = userEvent.setup();
    mountLibrary();
    await screen.findByText('Spacers.3mf');
    expect(names()).toEqual(['Spacers.3mf', 'Cover.gcode.3mf', 'Bracket.stl', 'Assembly.3mf']);
    expect(screen.getByTestId('folder-sidebar')).not.toBeVisible();
    const overview = await screen.findByRole('button', { name: /Files 4/ });
    expect(overview).toHaveAttribute('aria-expanded', 'false');
    await user.click(overview);
    expect(screen.getByText('Free:')).toBeVisible();

    await user.selectOptions(screen.getByRole('combobox', { name: 'Sort by' }), 'Most printed');
    expect(names()).toEqual(['Cover.gcode.3mf', 'Spacers.3mf', 'Assembly.3mf', 'Bracket.stl']);
    expect(localStorage.setItem).toHaveBeenCalledWith('library-sort-field', 'prints');
    expect(localStorage.setItem).toHaveBeenCalledWith('library-sort-direction', 'desc');
  });

  it('honours a saved sort and keeps the one-tap print action scoped to the chosen sliced file', async () => {
    vi.mocked(localStorage.getItem).mockImplementation(key => key === 'library-sort-field' ? 'name' : null);
    const user = userEvent.setup();
    mountLibrary();
    await screen.findByText('Bracket.stl');
    expect(names()[0]).toBe('Assembly.3mf');
    expect(screen.getByText('42 g')).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Print Assembly.3mf' })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Print Spacers.3mf' }));
    expect(await screen.findByRole('dialog')).toHaveTextContent('Print job 2');
    expect(screen.getByRole('checkbox', { name: 'Select Spacers.3mf' })).not.toBeChecked();
  });

  it('opens print settings for the single sliced upload even when other files are selected', async () => {
    server.use(http.post('/api/v1/library/files', () => HttpResponse.json({
      id: 91, filename: 'Plate.3mf', file_type: 'gcode.3mf', duplicate_of: 2,
    })));
    const user = userEvent.setup();
    const { container } = mountLibrary();
    await user.click(await screen.findByRole('button', { name: 'Select All' }));
    await user.click(screen.getByRole('button', { name: 'Upload' }));
    await user.upload(container.querySelector<HTMLInputElement>('input[type=file]')!, new File(['plate'], 'Plate.3mf'));
    await user.click(screen.getByRole('button', { name: 'Upload (1)' }));
    expect(await screen.findByRole('dialog')).toHaveTextContent('Print job 91');
    expect(screen.queryByRole('heading', { name: 'Upload Files' })).toBeNull();
    expect(screen.getByRole('checkbox', { name: 'Select Spacers.3mf' })).toBeChecked();
  });

  it('opens the dropped file directly after uploading to the selected folder', async () => {
    const upload = vi.fn();
    server.use(
      http.get('/api/v1/library/folders', () => HttpResponse.json([
        { id: 17, name: 'Workbench', file_count: 0, children: [], parent_id: null },
      ])),
      http.post('/api/v1/library/files', ({ request }) => {
        upload(new URL(request.url).searchParams.get('folder_id'));
        return HttpResponse.json({ id: 92, filename: 'Base.gcode.3mf', file_type: '3mf' });
      }),
    );
    const user = userEvent.setup();
    const { container } = mountLibrary();
    await user.selectOptions(await screen.findByRole('combobox', { name: 'Folders' }), '17');
    fireEvent.drop(container.querySelector('.ws-files')!, {
      dataTransfer: { files: [new File(['base'], 'Base.gcode.3mf')], types: ['Files'] },
    });
    await user.click(await screen.findByRole('button', { name: 'Upload (1)' }));
    expect(await screen.findByRole('dialog')).toHaveTextContent('Print job 92');
    expect(upload).toHaveBeenCalledWith('17');
  });

  it.each([
    ['multiple files', ['Plate.gcode.3mf', 'Source.3mf']],
    ['an unsliced project', ['Source.3mf']],
    ['an archive import', ['Kit.zip']],
    ['a user without queue access', ['Plate.gcode.3mf']],
  ] as const)('returns to Files after uploading %s', async (scenario, names) => {
    if (scenario === 'a user without queue access') {
      setAuthToken('test-token', 'session');
      server.use(
        http.get('*/api/v1/auth/status', () => HttpResponse.json({ auth_enabled: true, requires_setup: false })),
        http.get('*/api/v1/auth/me', () => HttpResponse.json({
          id: 7, username: 'operator', is_admin: false, permissions: ['library:read_all', 'library:upload'],
        })),
      );
    }
    try {
      const upload = vi.fn();
      server.use(
        http.post('/api/v1/library/files', () => {
          const filename = names[upload.mock.calls.length];
          upload();
          return HttpResponse.json({ id: 90 + upload.mock.calls.length, filename, file_type: '3mf' });
        }),
        http.post('/api/v1/library/files/extract-zip', () => {
          upload();
          return HttpResponse.json({ extracted: 2, errors: [] });
        }),
      );
      const user = userEvent.setup();
      const { container } = mountLibrary();
      await screen.findByText('Bracket.stl');
      await user.click(screen.getByRole('button', { name: 'Upload' }));
      await user.upload(container.querySelector<HTMLInputElement>('input[type=file]')!, names.map(name => new File(['x'], name)));
      await user.click(screen.getByRole('button', { name: `Upload (${names.length})` }));
      await waitFor(() => expect(screen.queryByRole('heading', { name: 'Upload Files' })).toBeNull());
      expect(upload).toHaveBeenCalledTimes(names.length);
      expect(screen.queryByRole('dialog')).toBeNull();
      expect(screen.getByText('Bracket.stl')).toBeVisible();
    } finally {
      setAuthToken(null);
    }
  });

  it.each([1, 2])('shows the configured auto-detect path only to its owner (user %s)', async (id) => {
    vi.stubEnv('VITE_BAMBUDDY_INBOX', '~/Bambuddy/Inbox');
    vi.stubEnv('VITE_BAMBUDDY_INBOX_OWNER', '1');
    setAuthToken('test-token', 'session');
    server.use(
      http.get('*/api/v1/auth/status', () => HttpResponse.json({ auth_enabled: true, requires_setup: false })),
      http.get('*/api/v1/auth/me', () => HttpResponse.json({
        id, username: 'operator', is_admin: false, permissions: ['library:read_all', 'library:upload'],
      })),
    );
    try {
      HTMLDialogElement.prototype.showModal = function () { this.open = true; };
      HTMLDialogElement.prototype.close = function () { this.open = false; };
      mountLibrary();
      await screen.findByText('Bracket.stl');
      fireEvent.click(screen.getByRole('button', { name: 'Actions' }));
      const inbox = screen.queryByRole('button', { name: 'Auto-detect folder' });
      if (id === 1) {
        expect(inbox).toBeVisible();
        fireEvent.click(inbox!);
        expect(screen.getByRole('dialog')).toHaveTextContent('~/Bambuddy/Inbox');
        fireEvent.click(screen.getByRole('button', { name: 'Close' }));
        expect(screen.queryByRole('dialog')).toBeNull();
      } else {
        expect(inbox).toBeNull();
      }
    } finally {
      vi.unstubAllEnvs();
      setAuthToken(null);
    }
  });

  it('opens preview from a compact list row without toggling selection', async () => {
    const user = userEvent.setup();
    mountLibrary();
    await screen.findByText('Bracket.stl');
    await user.click(screen.getByTitle('List view'));
    expect(screen.getByTitle('List view')).toHaveAttribute('aria-pressed', 'true');
    const row = screen.getByText('Bracket.stl').closest('[data-file-id]') as HTMLElement;
    await user.click(within(row).getByRole('button', { name: 'Preview Bracket.stl' }));
    expect(await screen.findByRole('dialog')).toHaveTextContent('Bracket.stl');
    expect(within(row).getByRole('checkbox')).not.toBeChecked();
  });

  it('combines prior print and sliced filters, then selects only the matching files', async () => {
    const user = userEvent.setup();
    mountLibrary();
    await user.click(await screen.findByRole('button', { name: 'Filters' }));
    await user.click(screen.getByRole('checkbox', { name: 'Printed' }));
    expect(names()).toEqual(['Spacers.3mf', 'Cover.gcode.3mf', 'Assembly.3mf']);
    await user.click(screen.getByRole('checkbox', { name: 'Sliced (GCODE)' }));
    expect(names()).toEqual(['Spacers.3mf', 'Cover.gcode.3mf']);
    await user.keyboard('{Escape}');
    expect(screen.getByRole('button', { name: 'Filters 2' })).toHaveFocus();
    await user.click(screen.getByRole('button', { name: 'Select All' }));
    expect(screen.getByText('2 selected')).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Clear filters' }));
    expect(screen.getByRole('checkbox', { name: 'Select Bracket.stl' })).not.toBeChecked();
    expect(screen.getByRole('checkbox', { name: 'Select Assembly.3mf' })).not.toBeChecked();
  });

  it('preserves a search box in an empty folder and clears every filter on recovery', async () => {
    server.use(
      http.get('/api/v1/library/folders', () => HttpResponse.json([
        { id: 17, name: 'Workbench', file_count: 0, children: [], parent_id: null },
      ])),
      http.get('/api/v1/library/files', ({ request }) => {
        const query = new URL(request.url).searchParams;
        return HttpResponse.json(!query.has('folder_id') || query.has('recursive') ? files : []);
      }),
    );
    const user = userEvent.setup();
    mountLibrary();
    await user.selectOptions(await screen.findByRole('combobox', { name: 'Folders' }), '17');
    await screen.findByText('Folder is empty');
    const search = screen.getByRole('searchbox', { name: 'Search files...' });
    await user.type(search, 'bracket');
    await screen.findByText('Bracket.stl');
    expect(search).toHaveFocus();
    await user.click(screen.getByRole('button', { name: 'Filters' }));
    await user.click(screen.getByRole('checkbox', { name: 'Printed' }));
    expect(await screen.findByText('No matching files')).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Clear filters' }));
    expect(await screen.findByText('Folder is empty')).toBeVisible();
    expect(search).toHaveValue('');
    expect(screen.getByRole('checkbox', { name: 'Printed' })).not.toBeChecked();
  });

  it('distinguishes a load error from an empty library and offers a retry', async () => {
    server.use(http.get('/api/v1/library/files', () => new HttpResponse(null, { status: 503 }), { once: true }));
    mountLibrary();
    const retry = await screen.findByRole('button', { name: 'Retry' });
    expect(screen.queryByText('No files yet')).not.toBeInTheDocument();
    fireEvent.click(retry);
    expect(await screen.findByText('Bracket.stl')).toBeVisible();
  });
});
