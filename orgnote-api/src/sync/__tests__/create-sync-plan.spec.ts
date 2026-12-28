import { expect, test, vi } from 'vitest';
import type { DiskFile, FileSystem } from '../../models/file-system';
import { createMemorySyncState } from '../memory-state';
import { createSyncPlan } from '../create-sync-plan';
import { hashContent } from '../utils/content-hash';
import type { RemoteFile, SyncApi, SyncedFile } from '../types';

const createSyncApiMock = (
  changes: RemoteFile[] = [],
  position?: {
    checkpoint: string;
    generation: string;
    reviewRequired?: boolean;
  }
): SyncApi => {
  const syncChangesGet = vi.fn(async () => ({
    data: {
      data: {
        changes,
        ...position,
        hasMore: false,
        serverTime: '2024-01-01T00:00:00Z',
      },
    },
  }));

  return { syncChangesGet } as unknown as SyncApi;
};

const createFsMock = (
  entries: DiskFile[],
  readFileImpl: (
    path: string,
    encoding?: 'utf8' | 'binary'
  ) => Promise<Uint8Array>
): FileSystem => {
  const readFile = vi.fn(readFileImpl);

  return {
    readDir: vi.fn(async () => entries),
    readFile,
  } as unknown as FileSystem;
};

test('createSyncPlan aborts an incomplete scan when a file is unreadable', async () => {
  const fs = createFsMock(
    [{ name: 'a.org', path: '/a.org', type: 'file', size: 10, mtime: 10 }],
    async () => {
      throw new Error('file locked');
    }
  );
  const api = createSyncApiMock();
  const state = createMemorySyncState();

  await expect(
    createSyncPlan({
      fs,
      api,
      state,
      rootPath: '/',
      enableContentHashCheck: true,
    })
  ).rejects.toThrow('file locked');
});

test('createSyncPlan requires a snapshot hash even when optional checks are disabled', async () => {
  const fs = createFsMock(
    [{ name: 'a.org', path: '/a.org', type: 'file', size: 10, mtime: 10 }],
    async () => {
      return new Uint8Array();
    }
  );
  const api = createSyncApiMock();
  const state = createMemorySyncState();

  const plan = await createSyncPlan({
    fs,
    api,
    state,
    rootPath: '/',
    enableContentHashCheck: false,
  });

  expect(plan.toUpload).toHaveLength(1);
  expect(fs.readFile).toHaveBeenCalledTimes(1);
});

test('createSyncPlan does not advance the checkpoint during preview', async () => {
  const oldSyncedAt = '2023-12-01T00:00:00Z';
  const fs = createFsMock(
    [
      { name: 'a.org', path: '/a.org', type: 'file', size: 10, mtime: 10 },
      { name: 'b.org', path: '/b.org', type: 'file', size: 10, mtime: 20 },
    ],
    async () => new Uint8Array()
  );
  const state = createMemorySyncState({
    files: {
      '/a.org': {
        mtime: 10,
        size: 10,
        version: 1,
        status: 'synced',
        syncedAt: oldSyncedAt,
      },
      '/b.org': {
        mtime: 10,
        size: 10,
        version: 1,
        status: 'synced',
        syncedAt: oldSyncedAt,
      },
    },
  });

  const plan = await createSyncPlan({
    fs,
    api: createSyncApiMock(),
    state,
    rootPath: '/',
  });

  expect(plan.toUpload.map(({ path }) => path)).toEqual(['/b.org']);
  expect((await state.getFile('/a.org'))?.syncedAt).toBe(oldSyncedAt);
  expect((await state.getFile('/b.org'))?.syncedAt).toBe(oldSyncedAt);
});

test('createSyncPlan ignores local extension runtime files', async () => {
  const fs = createFsMock(
    [
      {
        name: 'extensions',
        path: '/.orgnote/extensions',
        type: 'directory',
        size: 0,
        mtime: 10,
      },
    ],
    async () => new Uint8Array()
  );

  const plan = await createSyncPlan({
    fs,
    api: createSyncApiMock(),
    state: createMemorySyncState(),
    rootPath: '/',
  });

  expect(plan.toUpload).toHaveLength(0);
  expect(fs.readDir).toHaveBeenCalledTimes(1);
});

test('createSyncPlan ignores remote extension runtime files', async () => {
  const extensionPath = '/.orgnote/extensions/drawing-viewer/1.0.0/index.js';
  const remoteFile: RemoteFile = {
    path: extensionPath,
    version: 1,
    deleted: false,
    updatedAt: '2024-01-01T00:00:00Z',
  };

  const plan = await createSyncPlan({
    fs: createFsMock([], async () => new Uint8Array()),
    api: createSyncApiMock([remoteFile]),
    state: createMemorySyncState(),
    rootPath: '/',
  });

  expect(plan.toDownload).toHaveLength(0);
});

test('createSyncPlan ignores local conflict artifacts', async () => {
  const conflictPath = '/note.sync-conflict-100-device.org';
  const fs = createFsMock(
    [
      {
        name: 'note.sync-conflict-100-device.org',
        path: conflictPath,
        type: 'file',
        size: 10,
        mtime: 10,
      },
    ],
    async () => new Uint8Array()
  );

  const plan = await createSyncPlan({
    fs,
    api: createSyncApiMock(),
    state: createMemorySyncState(),
    rootPath: '/',
  });

  expect(plan.toUpload).toHaveLength(0);
});

test('createSyncPlan ignores remote conflict artifacts', async () => {
  const conflictPath = '/note.sync-conflict-100-device.org';
  const fs = createFsMock([], async () => new Uint8Array());
  const remoteFile: RemoteFile = {
    path: conflictPath,
    version: 2,
    deleted: false,
    updatedAt: '2024-01-01T00:00:00Z',
  };

  const plan = await createSyncPlan({
    fs,
    api: createSyncApiMock([remoteFile]),
    state: createMemorySyncState(),
    rootPath: '/',
  });

  expect(plan.toDownload).toHaveLength(0);
});

test('createSyncPlan does not delete tracked conflict artifacts remotely', async () => {
  const conflictPath = '/note.sync-conflict-100-device.org';
  const fs = createFsMock([], async () => new Uint8Array());
  const state = createMemorySyncState();
  await state.setFile(conflictPath, {
    mtime: 10,
    size: 10,
    version: 1,
    status: 'synced',
  });

  const plan = await createSyncPlan({
    fs,
    api: createSyncApiMock(),
    state,
    rootPath: '/',
  });

  expect(plan.toDeleteRemote).toHaveLength(0);
});

test('createSyncPlan keeps remote files inside an ignored directory', async () => {
  const fs = createFsMock(
    [
      {
        name: 'project~',
        path: '/project~',
        type: 'directory',
        size: 0,
        mtime: 10,
      },
    ],
    async () => new Uint8Array()
  );
  const state = createMemorySyncState({
    files: {
      '/project~/todo.org': {
        mtime: 10,
        size: 10,
        version: 1,
        status: 'synced',
      },
    },
  });

  const plan = await createSyncPlan({
    fs,
    api: createSyncApiMock(),
    state,
    rootPath: '/',
  });

  expect(plan.toDeleteRemote).toEqual([]);
});

test('createSyncPlan does not download files into an ignored directory', async () => {
  const remoteFile = {
    path: '/drafts/a.org',
    deleted: false,
    version: 2,
    updatedAt: '2024-01-01T00:00:00Z',
  } as RemoteFile;
  const fs = createFsMock([], async () => new Uint8Array());

  const plan = await createSyncPlan({
    fs,
    api: createSyncApiMock([remoteFile]),
    state: createMemorySyncState(),
    rootPath: '/',
    ignorePatterns: ['drafts'],
  });

  expect(plan.toDownload).toEqual([]);
});

const entry: DiskFile = {
  name: 'a.org',
  path: '/a.org',
  type: 'file',
  size: 1,
  mtime: 1,
};
const tracked = {
  mtime: 1,
  size: 1,
  status: 'synced',
  version: 1,
  syncedAt: '2024-01-01T00:00:00Z',
} as const;
const bytes = async () => new Uint8Array([1]);

test.each([
  ['/A.org', '/a.org'],
  ['/café.org', '/cafe\u0301.org'],
  ['/Notes/a.org', '/notes/b.org'],
  ['/notes', '/notes/b.org'],
])(
  'createSyncPlan quarantines ambiguous tracked and remote paths %s and %s',
  async (prior, path) => {
    const state = createMemorySyncState({ files: { [prior]: tracked } });
    const api = createSyncApiMock([
      { path, version: 1, deleted: false, updatedAt: '' },
    ]);
    const fs = createFsMock(
      [{ ...entry, path: '/other.org', name: 'other.org' }],
      bytes
    );
    const plan = await createSyncPlan({ state, api, fs, rootPath: '/' });
    expect(plan.blocked).toEqual([prior, path]);
    expect(plan.toDeleteRemote).toEqual([]);
    expect(plan.toDownload).toEqual([]);
    expect(plan.toUpload.map((file) => file.path)).toEqual(['/other.org']);
  }
);

test.each([1, 10])(
  'createSyncPlan requires review for empty or bulk deletion (%i)',
  async (count) => {
    const files = Object.fromEntries(
      Array.from({ length: count }, (_, i) => [`/${i}.org`, tracked])
    );
    const state = createMemorySyncState({ files });
    const fs = createFsMock(count === 1 ? [] : [entry], bytes);
    const remote = {
      path: '/new.org',
      deleted: false,
      version: 1,
      updatedAt: '',
    };
    const api = createSyncApiMock([remote]);
    const plan = await createSyncPlan({ state, api, fs, rootPath: '/' });
    expect(plan.blocked).toEqual(Object.keys(files));
    expect(plan.toDeleteRemote).toEqual([]);
    expect(plan.toDownload).toEqual([remote]);
    expect(plan.toUpload).toHaveLength(count === 1 ? 0 : 1);
    expect(await state.get()).toEqual({ files });
  }
);

test('createSyncPlan allows an empty scan to acknowledge tombstones without deleting files', async () => {
  const state = createMemorySyncState({ files: { [entry.path]: tracked } });
  const api = createSyncApiMock([
    { path: entry.path, version: 2, deleted: true, updatedAt: '' },
  ]);
  const plan = await createSyncPlan({
    state,
    api,
    fs: createFsMock([], bytes),
    rootPath: '/',
  });
  expect(plan.toDeleteLocal).toEqual([{ path: entry.path, version: 2 }]);
  expect(plan.toDeleteRemote).toEqual([]);
});

test('createSyncPlan aborts before fetching deltas when a nested directory is unreadable', async () => {
  const state = createMemorySyncState({ files: { '/notes/a.org': tracked } });
  const fs = createFsMock([], bytes);
  vi.mocked(fs.readDir)
    .mockResolvedValueOnce([
      { ...entry, type: 'directory', name: 'notes', path: '/notes' },
    ])
    .mockRejectedValueOnce(new Error('access denied'));
  const api = createSyncApiMock();
  await expect(
    createSyncPlan({ state, api, fs, rootPath: '/' })
  ).rejects.toThrow('access denied');
  expect(api.syncChangesGet).not.toHaveBeenCalled();
});

test('createSyncPlan checks for a lost acknowledgement outside the incremental window', async () => {
  const file = { ...tracked, attemptedHash: 'b', contentHash: 'a' };
  const state = createMemorySyncState({ files: { [entry.path]: file } });
  const api = createSyncApiMock([
    {
      path: entry.path,
      version: 2,
      deleted: false,
      contentHash: 'b',
      updatedAt: '',
    },
  ]);
  const plan = await createSyncPlan({
    state,
    api,
    fs: createFsMock([entry], bytes),
    rootPath: '/',
  });
  expect(vi.mocked(api.syncChangesGet).mock.calls[0][0]).toBeUndefined();
  expect(plan.toDownload[0]).toMatchObject({ intent: 'recover', version: 2 });
  expect(await state.getFile(entry.path)).toEqual(file);
});

test('createSyncPlan skips unsafe local names before reading and blocks writes below ambiguous directories', async () => {
  const invalid = '/10:30.org';
  const dirs = ['/Docs', '/docs'].map((path) => ({
    ...entry,
    path,
    type: 'directory' as const,
  }));
  const fs = createFsMock([...dirs, { ...entry, path: invalid }, entry], bytes);
  const state = createMemorySyncState({
    files: { '/docs/old.org': tracked, [invalid]: tracked },
  });
  const api = createSyncApiMock(
    ['/DOCS/new.org', '/bad:name.org'].map((path) => ({
      path,
      version: 1,
      deleted: false,
      updatedAt: '',
    }))
  );
  const plan = await createSyncPlan({ state, api, fs, rootPath: '/' });
  expect(fs.readDir).toHaveBeenCalledTimes(1);
  expect(fs.readFile).toHaveBeenCalledTimes(1);
  expect(plan.blocked).toEqual(
    expect.arrayContaining([
      invalid,
      '/docs/old.org',
      '/DOCS/new.org',
      '/bad:name.org',
    ])
  );
  expect(plan.toUpload.map((file) => file.path)).toEqual([entry.path]);
  expect(plan.toDownload).toEqual([]);
  expect(plan.toDeleteRemote).toEqual([]);
});

test('createSyncPlan excludes acknowledged tombstones from live name collisions', async () => {
  const path = '/A.org';
  const state = createMemorySyncState({
    files: { [path]: { ...tracked, deleted: true } },
  });
  const api = createSyncApiMock([
    { path, deleted: true, version: 1, updatedAt: '' },
  ]);
  const plan = await createSyncPlan({
    state,
    api,
    fs: createFsMock([entry], bytes),
    rootPath: '/',
  });
  expect(plan.toUpload.map((file) => file.path)).toEqual([entry.path]);
  expect(plan.toDeleteRemote).toEqual([]);
});

test('createSyncPlan holds mixed bulk deletes but still acknowledges both-deleted paths', async () => {
  const contentHash = await hashContent(await bytes());
  const paths = Array.from({ length: 9 }, (_, i) => `/${i}.org`);
  const files = Object.fromEntries(
    [...paths, '/missing.org', '/gone.org'].map((path) => [
      path,
      { ...tracked, contentHash },
    ])
  );
  const state = createMemorySyncState({ files });
  const fs = createFsMock(
    [...paths.map((path) => ({ ...entry, path })), entry],
    bytes
  );
  const api = createSyncApiMock(
    [...paths, '/gone.org'].map((path) => ({
      path,
      version: 2,
      deleted: true,
      updatedAt: '',
    }))
  );
  const plan = await createSyncPlan({ state, api, fs, rootPath: '/' });
  expect(plan.toDeleteRemote).toEqual([]);
  expect(plan.toDeleteLocal).toEqual([{ path: '/gone.org', version: 2 }]);
  expect(plan.blocked).toEqual(['/missing.org', ...paths]);
  expect(plan.toUpload.map((file) => file.path)).toEqual([entry.path]);
});

test('createSyncPlan never releases a held deletion when a download repopulates the vault', async () => {
  const state = createMemorySyncState({ files: { '/old.org': tracked } });
  const api = createSyncApiMock([
    { path: entry.path, version: 1, deleted: false, updatedAt: '' },
  ]);
  const plan = await createSyncPlan({
    state,
    api,
    fs: createFsMock([], bytes),
    rootPath: '/',
  });
  expect(plan.blocked).toEqual(['/old.org']);
  await state.holdDeletions(plan.blocked!);
  await state.setFile(entry.path, {
    ...tracked,
    contentHash: await hashContent(await bytes()),
  });
  const restarted = createMemorySyncState(await state.get());
  const next = await createSyncPlan({
    state: restarted,
    api,
    fs: createFsMock([entry], bytes),
    rootPath: '/',
  });
  expect(next.toDeleteRemote).toEqual([]);
  expect(next.blocked).toEqual(['/old.org']);
  expect(next.unchangedPaths).toEqual([entry.path]);
});

const saved = { checkpoint: 'prior', generation: 'epoch' };
const next = { ...saved, checkpoint: 'next' };
const boundState = (file: SyncedFile = tracked) => ({
  ...createMemorySyncState(),
  get: async () => ({ files: { [entry.path]: file }, ...saved }),
  setCheckpoint: vi.fn(),
});

test('createSyncPlan returns but never persists the checkpoint during preview', async () => {
  const state = boundState();
  const api = createSyncApiMock([], next);
  const fs = createFsMock([entry], bytes);
  const plan = await createSyncPlan({ state, api, fs, rootPath: '/' });
  expect(plan).toMatchObject(next);
  expect(api.syncChangesGet).toHaveBeenCalledWith(undefined, 100, undefined, {
    headers: { 'X-Sync-Protocol': '2', 'X-Sync-Checkpoint': 'prior' },
  });
  expect(state.setCheckpoint).not.toHaveBeenCalled();
});

test('createSyncPlan requests a full feed for attempted uploads without rebinding', async () => {
  const state = boundState({ ...tracked, attemptedHash: 'pending' });
  const api = createSyncApiMock([], { ...next, generation: 'other' });
  const fs = createFsMock([entry], bytes);
  await expect(
    createSyncPlan({ state, api, fs, rootPath: '/' })
  ).rejects.toThrow('Review required');
  expect(api.syncChangesGet).toHaveBeenCalledWith(undefined, 100, undefined, {
    headers: { 'X-Sync-Protocol': '2' },
  });
  expect(state.setCheckpoint).not.toHaveBeenCalled();
});

test('createSyncPlan uses timestamps only after detecting a legacy server', async () => {
  const state = createMemorySyncState({ files: { [entry.path]: tracked } });
  const api = createSyncApiMock();
  const fs = createFsMock([entry], bytes);
  const plan = await createSyncPlan({ state, api, fs, rootPath: '/' });
  expect(vi.mocked(api.syncChangesGet).mock.calls).toEqual([
    [undefined, 100, undefined, { headers: { 'X-Sync-Protocol': '2' } }],
    [Date.parse(tracked.syncedAt), 100, undefined],
  ]);
  expect(plan).not.toHaveProperty('checkpoint');
});

test('createSyncPlan starts the first v2 feed without a legacy timestamp', async () => {
  const state = createMemorySyncState({ files: { [entry.path]: tracked } });
  const api = createSyncApiMock([], next);
  const fs = createFsMock([entry], bytes);
  const plan = await createSyncPlan({ state, api, fs, rootPath: '/' });
  expect(plan).toMatchObject(next);
  expect(api.syncChangesGet).toHaveBeenCalledExactlyOnceWith(
    undefined,
    100,
    undefined,
    {
      headers: { 'X-Sync-Protocol': '2' },
    }
  );
});

test('createSyncPlan refuses to rebind a nonempty vault after a reset even with no saved state', async () => {
  const api = createSyncApiMock([], { ...next, reviewRequired: true });
  const state = createMemorySyncState();
  await expect(
    createSyncPlan({
      state,
      api,
      fs: createFsMock([entry], bytes),
      rootPath: '/',
    })
  ).rejects.toThrow('Remote reset');
  const plan = await createSyncPlan({
    state,
    api,
    fs: createFsMock([], bytes),
    rootPath: '/',
  });
  expect(plan.generation).toBe(next.generation);
  expect(await state.get()).toEqual({ files: {} });
});

test('createSyncPlan replays an unapplied change without fetching the failed page again', async () => {
  const { captureSyncReplay } = await import('../replay');
  const file = {
    path: '/unread.org',
    version: 1,
    deleted: false,
    updatedAt: tracked.syncedAt!,
  };
  const state = createMemorySyncState(saved);
  const fs = createFsMock([], bytes);
  const input = { state, fs, rootPath: '/' };
  const failed = await createSyncPlan({
    ...input,
    api: createSyncApiMock([file], next),
  });
  await captureSyncReplay(failed, state);
  expect((await state.get()).checkpoint).toBe(saved.checkpoint);
  const restart = createMemorySyncState(await state.get());
  const api = createSyncApiMock([], next);
  const retry = await createSyncPlan({ ...input, state: restart, api });
  expect(retry.toDownload).toEqual([file]);
  expect(api.syncChangesGet).toHaveBeenCalledWith(undefined, 100, undefined, {
    headers: { 'X-Sync-Protocol': '2', 'X-Sync-Checkpoint': 'next' },
  });
  const newer = { ...file, version: 2 };
  const updated = await createSyncPlan({
    ...input,
    state: restart,
    api: createSyncApiMock([newer], next),
  });
  expect(updated.toDownload).toEqual([newer]);
  await restart.setCheckpoint?.(next.checkpoint, next.generation);
  expect((await restart.get()).replay).toBeUndefined();
});

test('createSyncPlan replays edit-delete conflicts but drops untracked absent tombstones', async () => {
  const { captureSyncReplay } = await import('../replay');
  const edited = {
    path: entry.path,
    version: 2,
    deleted: true,
    updatedAt: tracked.syncedAt!,
  };
  const absent = { ...edited, path: '/gone.org' };
  const state = createMemorySyncState(saved);
  const plan = await createSyncPlan({
    api: createSyncApiMock([edited, absent], next),
    state,
    fs: createFsMock([entry], bytes),
    rootPath: '/',
  });
  await captureSyncReplay(plan, state);
  expect((await state.get()).replay?.files).toEqual([edited]);
});

test('createSyncPlan keeps incoming recovery records independent of local edits', async () => {
  const conflicts = [{ id: 'f'.repeat(64), path: '/a.org' }];
  const position = { checkpoint: 'here', generation: 'active', conflicts };
  const api = createSyncApiMock([], position);
  const entries = ['a.org', 'b.org'].map((name) => ({
    path: `/${name}`,
    name,
    size: 1,
    type: 'file' as const,
    mtime: 1,
  }));
  const fs = createFsMock(entries, async () => new Uint8Array([4]));
  const state = createMemorySyncState();
  const result = await createSyncPlan({ state, fs, api, rootPath: '/' });
  expect(result.conflicts).toEqual(conflicts);
  expect(result.blocked).toBeUndefined();
  expect(result.toUpload.map((f) => f.path)).toEqual(['/a.org', '/b.org']);
  expect(await state.get()).toEqual({ files: {} });
});

const OLD_MTIME = Date.now() - 86_400_000;

const syncedEntry = async (bytes: Uint8Array): Promise<SyncedFile> => ({
  mtime: OLD_MTIME,
  size: bytes.length,
  contentHash: await hashContent(bytes),
  version: 1,
  status: 'synced',
  syncedAt: '2024-01-01T00:00:00Z',
});

const diskEntry = (
  path: string,
  size: number,
  mtime = OLD_MTIME
): DiskFile => ({
  name: path.slice(1),
  path,
  type: 'file',
  size,
  mtime,
});

test('createSyncPlan reuses verified hashes and reads only files whose stat changed', async () => {
  const kept = new TextEncoder().encode('kept');
  const saved = new TextEncoder().encode('saved');
  const fs = createFsMock(
    [
      diskEntry('/kept.org', kept.length),
      diskEntry('/saved.org', saved.length, OLD_MTIME + 1),
    ],
    async (path) =>
      path === '/kept.org' ? kept : new TextEncoder().encode('saved!')
  );
  const state = createMemorySyncState({
    files: {
      '/kept.org': await syncedEntry(kept),
      '/saved.org': await syncedEntry(saved),
    },
  });
  const plan = await createSyncPlan({
    fs,
    api: createSyncApiMock(),
    state,
    rootPath: '/',
    reuseVerifiedHashes: true,
  });
  expect(fs.readFile).toHaveBeenCalledTimes(1);
  expect(fs.readFile).toHaveBeenCalledWith('/saved.org', 'binary');
  expect(plan.toUpload.map((file) => file.path)).toEqual(['/saved.org']);
  expect(plan.unchangedPaths).toEqual(['/kept.org']);
});

test('createSyncPlan full verification catches a same-size same-mtime edit that reuse misses', async () => {
  const original = new TextEncoder().encode('aaaa');
  const edited = new TextEncoder().encode('bbbb');
  const fs = createFsMock([diskEntry('/a.org', 4)], async () => edited);
  const files = { '/a.org': await syncedEntry(original) };
  const options = { fs, api: createSyncApiMock(), rootPath: '/' };
  const reused = await createSyncPlan({
    ...options,
    state: createMemorySyncState({ files }),
    reuseVerifiedHashes: true,
  });
  expect(reused.toUpload).toEqual([]);
  const verified = await createSyncPlan({
    ...options,
    state: createMemorySyncState({ files }),
  });
  expect(verified.toUpload.map((file) => file.path)).toEqual(['/a.org']);
});

test('createSyncPlan with reused hashes still detects deletions from the full listing', async () => {
  const bytes = new TextEncoder().encode('gone');
  const fs = createFsMock(
    [diskEntry('/kept.org', bytes.length)],
    async () => bytes
  );
  const state = createMemorySyncState({
    files: {
      '/gone.org': await syncedEntry(bytes),
      '/kept.org': await syncedEntry(bytes),
    },
  });
  const plan = await createSyncPlan({
    fs,
    api: createSyncApiMock(),
    state,
    rootPath: '/',
    reuseVerifiedHashes: true,
  });
  expect(plan.toDeleteRemote.map((file) => file.path)).toEqual(['/gone.org']);
  expect(fs.readFile).not.toHaveBeenCalled();
});

const watchedVault = async (changes: RemoteFile[] = []) => {
  const path = '/notes/a.org';
  const other = '/other/b.org';
  const contentHash = await hashContent(new Uint8Array([1]));
  const tracked: SyncedFile = {
    status: 'synced',
    version: 1,
    mtime: 1,
    size: 1,
    contentHash,
  };
  const state = createMemorySyncState({
    files: { [path]: tracked, [other]: tracked },
  });
  const entry = (path: string, type: DiskFile['type']): DiskFile => ({
    path,
    type,
    name: path.split('/').at(-1)!,
    size: 1,
    mtime: 1,
  });
  const dirs: Record<string, DiskFile[]> = {
    '/': [entry('/notes', 'directory'), entry('/other', 'directory')],
    '/notes': [entry(path, 'file')],
    '/other': [entry(other, 'file')],
  };
  const fs = createFsMock([], async () => new Uint8Array([2]));
  fs.readDir = vi.fn(async (dir: string) => dirs[dir]!);
  const params = {
    fs,
    state,
    api: createSyncApiMock(changes),
    rootPath: '/',
    reuseVerifiedHashes: true,
    changedPaths: [path],
  };
  return { params, dirs, path, other };
};

test('createSyncPlan rehashes watched same-stat edits without treating skipped paths as deleted', async () => {
  const { params, path } = await watchedVault();
  const plan = await createSyncPlan(params);
  expect(params.fs.readDir).toHaveBeenCalledTimes(2);
  expect(params.fs.readFile).toHaveBeenCalledTimes(1);
  expect(plan.toUpload.map((file) => file.path)).toEqual([path]);
  expect(plan.toDeleteRemote).toEqual([]);
});

test('createSyncPlan confirms a missing watched path with a complete listing', async () => {
  const { params, dirs, path } = await watchedVault();
  dirs['/notes'] = [];
  const plan = await createSyncPlan(params);
  expect(params.fs.readDir).toHaveBeenCalledWith('/other');
  expect(plan.toDeleteRemote).toEqual([{ path, version: 1 }]);
});

test('createSyncPlan expands watched scans on remote changes and retains same-stat hints', async () => {
  const { params, path, other } = await watchedVault([
    {
      path: '/other/b.org',
      version: 2,
      deleted: true,
      updatedAt: '2024-01-01T00:00:00Z',
    },
  ]);
  const plan = await createSyncPlan(params);
  expect(plan.toUpload.map((file) => file.path)).toEqual([path]);
  expect(plan.toDeleteLocal.map((file) => file.path)).toEqual([other]);
});

test('createSyncPlan full verification repairs missed same-stat events outside the watched subtree', async () => {
  const { params, other } = await watchedVault();
  const plan = await createSyncPlan({ ...params, reuseVerifiedHashes: false });
  expect(plan.toUpload.map((file) => file.path)).toContain(other);
});

test('createSyncPlan refuses aliases beside a watched file instead of narrowing them away', async () => {
  const { params, dirs, path } = await watchedVault();
  dirs['/notes']!.push({
    ...dirs['/notes']![0]!,
    path: '/notes/A.org',
    name: 'A.org',
  });
  const plan = await createSyncPlan(params);
  expect(plan.blocked).toContain(path);
  expect(plan.toUpload).toEqual([]);
  expect(plan.toDeleteRemote).toEqual([]);
});

test('createSyncPlan catches a missed external edit on the next unscoped listing without rehashing unchanged notes', async () => {
  const { params, dirs, other } = await watchedVault();
  dirs['/other']![0]!.mtime++;
  const scoped = await createSyncPlan(params);
  expect(scoped.toUpload.map(({ path }) => path)).not.toContain(other);
  vi.mocked(params.fs.readFile).mockClear();
  const next = await createSyncPlan({ ...params, changedPaths: undefined });
  expect(next.toUpload.map(({ path }) => path)).toEqual([other]);
  expect(params.fs.readFile).toHaveBeenCalledTimes(1);
});

test('createSyncPlan pairs an unchanged move but holds a possible move with edits or duplicate destinations', async () => {
  const original = await syncedEntry(await bytes());
  const state = createMemorySyncState({ files: { '/old.org': original } });
  const params = { state, api: createSyncApiMock(), rootPath: '/' };
  const moved = await createSyncPlan({
    ...params,
    fs: createFsMock([entry], bytes),
  });
  expect(moved.toDeleteRemote).toEqual([
    { path: '/old.org', version: 1, movedTo: entry.path },
  ]);
  const edited = createFsMock([entry], async () => new Uint8Array([2]));
  const copies = createFsMock([entry, diskEntry('/copy.org', 1)], bytes);
  for (const fs of [edited, copies]) {
    const plan = await createSyncPlan({ ...params, fs });
    expect(plan.toDeleteRemote).toEqual([]);
    expect(plan.heldDeletions).toEqual([{ path: '/old.org', version: 1 }]);
  }
});

test('createSyncPlan holds a remote rename with edits without blocking the destination download', async () => {
  const original = await syncedEntry(await bytes());
  const state = createMemorySyncState({ files: { [entry.path]: original } });
  const api = createSyncApiMock([
    { path: entry.path, version: 2, updatedAt: '', deleted: true },
    {
      path: '/new.org',
      version: 1,
      updatedAt: '',
      deleted: false,
      contentHash: 'different',
    },
  ]);
  const plan = await createSyncPlan({
    state,
    api,
    fs: createFsMock([entry], bytes),
    rootPath: '/',
  });
  expect(plan.toDeleteLocal).toEqual([]);
  expect(plan.heldDeletions?.[0].path).toBe(entry.path);
  expect(plan.toDownload[0].path).toBe('/new.org');
});

const NFC_NOTE = '/Спайдермен.org';
const NFD_NOTE = NFC_NOTE.normalize('NFD');
const noteEntry = (path: string): DiskFile => ({
  name: path.slice(1),
  path,
  type: 'file',
  size: 1,
  mtime: 1,
});

test('createSyncPlan matches an NFC server path to the one decomposed file on disk', async () => {
  const contentHash = await hashContent(new Uint8Array([1]));
  const state = createMemorySyncState({
    files: { [NFD_NOTE]: { ...tracked, contentHash } },
  });
  const api = createSyncApiMock([
    { path: NFC_NOTE, version: 1, deleted: false, updatedAt: '', contentHash },
  ]);
  const fs = createFsMock([noteEntry(NFD_NOTE)], bytes);

  const plan = await createSyncPlan({
    state,
    api,
    fs,
    rootPath: '/',
    enableContentHashCheck: true,
  });

  expect(plan.blocked).toBeUndefined();
  expect(plan.unchangedPaths).toEqual([NFD_NOTE]);
  expect([
    ...plan.toUpload,
    ...plan.toDownload,
    ...plan.toDeleteRemote,
    ...plan.toDeleteLocal,
  ]).toEqual([]);
});

test('createSyncPlan blocks an NFC server path while both spellings exist on disk', async () => {
  const api = createSyncApiMock([
    { path: NFC_NOTE, version: 1, deleted: false, updatedAt: '' },
  ]);
  const fs = createFsMock([noteEntry(NFC_NOTE), noteEntry(NFD_NOTE)], bytes);

  const plan = await createSyncPlan({
    state: createMemorySyncState(),
    api,
    fs,
    rootPath: '/',
  });

  expect(plan.blocked).toEqual(expect.arrayContaining([NFC_NOTE, NFD_NOTE]));
  expect(plan.toDownload).toEqual([]);
  expect(plan.toUpload).toEqual([]);
});

test('createSyncPlan applies a decomposed ignore pattern to both spellings', async () => {
  const api = createSyncApiMock([
    { path: NFC_NOTE, version: 1, deleted: false, updatedAt: '' },
  ]);
  const fs = createFsMock([noteEntry(NFD_NOTE)], bytes);

  const plan = await createSyncPlan({
    state: createMemorySyncState(),
    api,
    fs,
    rootPath: '/',
    ignorePatterns: [NFD_NOTE.slice(1)],
  });

  expect([...plan.toUpload, ...plan.toDownload]).toEqual([]);
});

test.each(['cafe*.org', 'cafe?.org', 'café.org', 'café.org'])(
  'createSyncPlan ignores both spellings of café.org for the pattern %s',
  async (pattern) => {
    const name = '/café.org';
    const api = createSyncApiMock([
      {
        path: name.normalize('NFC'),
        version: 1,
        deleted: false,
        updatedAt: '',
      },
    ]);
    const fs = createFsMock([noteEntry(name)], bytes);

    const plan = await createSyncPlan({
      state: createMemorySyncState(),
      api,
      fs,
      rootPath: '/',
      ignorePatterns: [pattern],
    });

    expect([...plan.toUpload, ...plan.toDownload]).toEqual([]);
  }
);

test('createSyncPlan blocks rather than merges a tracked NFC entry and a lone decomposed file on disk', async () => {
  const state = createMemorySyncState({ files: { [NFC_NOTE]: tracked } });
  const api = createSyncApiMock([
    { path: NFC_NOTE, version: 1, deleted: false, updatedAt: '' },
  ]);
  const fs = createFsMock([noteEntry(NFD_NOTE)], bytes);

  const plan = await createSyncPlan({ state, api, fs, rootPath: '/' });

  expect(plan.blocked).toEqual(expect.arrayContaining([NFC_NOTE, NFD_NOTE]));
  expect([
    ...plan.toUpload,
    ...plan.toDownload,
    ...plan.toDeleteRemote,
    ...plan.toDeleteLocal,
  ]).toEqual([]);
});

test('createSyncPlan keeps e.org visible under the bracket pattern [é].org', async () => {
  const fs = createFsMock([noteEntry('/e.org')], bytes);

  const plan = await createSyncPlan({
    state: createMemorySyncState(),
    api: createSyncApiMock(),
    fs,
    rootPath: '/',
    ignorePatterns: ['[é].org'],
  });

  expect(plan.toUpload.map((file) => file.path)).toEqual(['/e.org']);
});
