/**
 * Tests for folder deletion permission gating in the File Manager tree (#1781).
 *
 * Users with only library:delete_own may delete empty, unlinked, non-external
 * folders; everything else stays behind library:delete_all.
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { render } from '../utils';
import { server } from '../mocks/server';
import { FileManagerPage } from '../../pages/FileManagerPage';
import { setAuthToken } from '../../api/client';

const mockFolders = [
  {
    id: 1,
    name: 'EmptyOne',
    parent_id: null,
    file_count: 0,
    project_id: null,
    archive_id: null,
    project_name: null,
    archive_name: null,
    is_external: false,
    children: [],
  },
  {
    id: 2,
    name: 'HasFiles',
    parent_id: null,
    file_count: 3,
    project_id: null,
    archive_id: null,
    project_name: null,
    archive_name: null,
    is_external: false,
    children: [],
  },
  {
    id: 3,
    name: 'LinkedEmpty',
    parent_id: null,
    file_count: 0,
    project_id: 1,
    archive_id: null,
    project_name: 'My Project',
    archive_name: null,
    is_external: false,
    children: [],
  },
];

function mockAuthUser(permissions: string[]) {
  setAuthToken('test-token', 'session');
  server.use(
    http.get('*/api/v1/auth/status', () =>
      HttpResponse.json({ auth_enabled: true, requires_setup: false }),
    ),
    http.get('*/api/v1/auth/me', () =>
      HttpResponse.json({
        id: 7,
        username: 'operator1',
        is_admin: false,
        permissions,
      }),
    ),
  );
}

async function openFolderMenu(user: ReturnType<typeof userEvent.setup>, folderName: string) {
  // Walk up to the row itself rather than assuming the name is its direct
  // child — the name sits in a wrapper that also holds the optional
  // last-activity line (#2680).
  const row = screen.getByText(folderName).closest('div.group')!;
  const buttons = within(row).getAllByRole('button');
  // The kebab (MoreVertical) menu toggle is the last button in the row
  await user.click(buttons[buttons.length - 1]);
  return row;
}

describe('FileManager folder deletion gating (#1781)', () => {
  beforeEach(() => {
    server.use(
      http.get('/api/v1/library/folders', () => HttpResponse.json(mockFolders)),
      http.get('/api/v1/library/files', () => HttpResponse.json([])),
      http.get('/api/v1/library/stats', () =>
        HttpResponse.json({
          total_files: 3,
          total_folders: 3,
          total_size_bytes: 1024,
          disk_free_bytes: 10737418240,
          disk_total_bytes: 107374182400,
        }),
      ),
      http.get('/api/v1/projects/', () => HttpResponse.json([{ id: 1, name: 'My Project', color: '#00ae42' }])),
      http.get('/api/v1/archives/', () => HttpResponse.json([])),
    );
  });

  afterEach(() => {
    setAuthToken(null);
  });

  const deleteOwn = ['library:read_own', 'library:delete_own'];
  const noPermission = 'You do not have permission to delete folders';

  it.each([
    { folder: 'EmptyOne', permissions: deleteOwn, tooltip: null },
    {
      folder: 'HasFiles',
      permissions: deleteOwn,
      tooltip: 'You can only delete your own folders when everything in them is yours, or empty folders without an owner',
    },
    { folder: 'LinkedEmpty', permissions: deleteOwn, tooltip: noPermission },
    { folder: 'EmptyOne', permissions: ['library:read_own'], tooltip: noPermission },
    { folder: 'HasFiles', permissions: ['library:read_all', 'library:delete_all'], tooltip: null },
  ])('gates deletion of $folder with $permissions', async ({ folder, permissions, tooltip }) => {
    mockAuthUser(permissions);
    render(<FileManagerPage />);
    await screen.findByText(folder);

    const row = await openFolderMenu(userEvent.setup(), folder);
    const deleteButton = within(row).getByRole('button', { name: 'Delete' });
    if (tooltip === null) {
      expect(deleteButton).toBeEnabled();
    } else {
      expect(deleteButton).toBeDisabled();
      expect(deleteButton).toHaveAttribute('title', tooltip);
    }
  });
});

// #3201: the backend says per folder what the current user may do with it.
function ownedFolder(overrides: Record<string, unknown>) {
  return {
    parent_id: null,
    file_count: 0,
    project_id: null,
    archive_id: null,
    project_name: null,
    archive_name: null,
    is_external: false,
    external_path: null,
    external_readonly: false,
    latest_activity_at: null,
    created_by_id: 7,
    shared: false,
    can_write: true,
    can_rename: true,
    can_delete: true,
    children: [],
    ...overrides,
  };
}

describe('FileManager folder ownership (#3201)', () => {
  const folders = [
    ownedFolder({ id: 10, name: 'MyModels', file_count: 4 }),
    ownedFolder({ id: 11, name: 'ClassProject', created_by_id: 1, shared: true, can_rename: false, can_delete: false }),
    ownedFolder({ id: 12, name: 'PassThrough', created_by_id: 1, can_write: false, can_rename: false, can_delete: false }),
  ];
  let sharedBody: unknown = null;

  beforeEach(() => {
    sharedBody = null;
    server.use(
      http.get('/api/v1/library/folders', () => HttpResponse.json(folders)),
      http.get('/api/v1/library/files', () => HttpResponse.json([])),
      http.get('/api/v1/library/stats', () =>
        HttpResponse.json({
          total_files: 4,
          total_folders: 3,
          total_size_bytes: 1024,
          disk_free_bytes: 10737418240,
          disk_total_bytes: 107374182400,
        }),
      ),
      http.put('/api/v1/library/folders/:id', async ({ request, params }) => {
        sharedBody = await request.json();
        return HttpResponse.json(ownedFolder({ id: Number(params.id), name: 'x', created_at: '', updated_at: '' }));
      }),
    );
  });

  afterEach(() => {
    setAuthToken(null);
  });

  it('lets an owner rename and delete their own non-empty folder', async () => {
    mockAuthUser(['library:read_own', 'library:update_own', 'library:delete_own']);
    render(<FileManagerPage />);
    await waitFor(() => expect(screen.getByText('MyModels')).toBeInTheDocument());

    const user = userEvent.setup();
    const row = await openFolderMenu(user, 'MyModels');
    expect(within(row).getByRole('button', { name: 'Rename' })).not.toBeDisabled();
    expect(within(row).getByRole('button', { name: 'Delete' })).not.toBeDisabled();
    // Sharing stays with library:update_all.
    expect(within(row).queryByRole('button', { name: 'Share with everyone' })).not.toBeInTheDocument();
  });

  it("disables rename on someone else's shared folder and marks it shared", async () => {
    mockAuthUser(['library:read_own', 'library:update_own', 'library:delete_own']);
    render(<FileManagerPage />);
    await waitFor(() => expect(screen.getByText('ClassProject')).toBeInTheDocument());

    const user = userEvent.setup();
    const row = await openFolderMenu(user, 'ClassProject');
    expect(within(row).getByTitle('Shared with everyone')).toBeInTheDocument();
    expect(within(row).getByRole('button', { name: 'Rename' })).toBeDisabled();
  });

  it.each([
    ['MyModels', 'Share with everyone', true],
    ['ClassProject', 'Stop sharing', false],
  ])('updates sharing for %s via "%s"', async (folder, label, shared) => {
    mockAuthUser(['library:read_all', 'library:update_all']);
    render(<FileManagerPage />);
    await screen.findByText(folder);

    const user = userEvent.setup();
    const row = await openFolderMenu(user, folder);
    await user.click(within(row).getByRole('button', { name: label }));
    await waitFor(() => expect(sharedBody).toEqual({ shared }));
  });

  it('disables upload in a folder the user can only pass through', async () => {
    mockAuthUser(['library:read_own', 'library:upload']);
    render(<FileManagerPage />);
    await waitFor(() => expect(screen.getByText('PassThrough')).toBeInTheDocument());

    const user = userEvent.setup();
    const upload = screen.getByRole('button', { name: 'Upload' });
    expect(upload).not.toBeDisabled();
    await user.click(screen.getByText('PassThrough'));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Upload' })).toBeDisabled());
    expect(screen.getByRole('button', { name: 'Upload' })).toHaveAttribute(
      'title',
      'You can only add to your own folders and folders shared with everyone',
    );
    expect(screen.getByRole('button', { name: 'New Folder' })).toBeDisabled();

    await user.click(screen.getByText('ClassProject'));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Upload' })).not.toBeDisabled());
  });
});
