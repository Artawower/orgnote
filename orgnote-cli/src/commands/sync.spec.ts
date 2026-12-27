import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createMemorySyncState, hashContent } from 'orgnote-api';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { syncFiles } from './sync.js';

const { sync, log, http } = vi.hoisted(() => ({
  http: { get: vi.fn() },
  sync: {
    syncChangesGet: vi.fn(),
    uploadFile: vi.fn(),
    downloadFile: vi.fn(),
    deleteFile: vi.fn(),
  },
  log: vi.fn(),
}));

vi.mock('./sdk.js', () => ({ getApi: () => ({ sync, http }) }));
vi.mock('../logger.js', () => ({
  getLogger: () => ({ info: log, warn: log, error: log }),
}));
vi.mock('../adapters/sync-state.js', () => ({ createSyncState: () => state }));
vi.mock('../adapters/base-content-store.js', () => ({
  createFileBaseContentStore: () => ({
    get: vi.fn(),
    set: vi.fn(),
    remove: vi.fn(),
  }),
}));

const serverTime = '2026-01-01T00:00:00Z';
const tracked = { mtime: 1, size: 1, version: 1, status: 'synced' as const };
const changes = (changes: unknown[] = [], time = serverTime) => ({
  data: { data: { changes, hasMore: false, serverTime: time } },
});
const acknowledged = (version: number) => ({ data: { data: { version } } });
const config = {
  name: 'fake-account',
  remoteAddress: 'https://example.test',
  token: 'fake-token',
  rootFolder: '',
  debug: true,
  ignorePatterns: [],
  logPath: '',
  backupCount: 0,
  backupDir: '',
};
const write = (name: string, content: string) =>
  writeFileSync(join(config.rootFolder, name), content);
const createCliState = () => {
  let verifiedAt: number | undefined;
  return Object.assign(createMemorySyncState(), {
    verifiedAt: () => verifiedAt,
    markVerified: vi.fn((at: number) => {
      verifiedAt = at;
    }),
  });
};
let state: ReturnType<typeof createCliState>;

beforeEach(async () => {
  vi.resetAllMocks();
  config.rootFolder = mkdtempSync(join(tmpdir(), 'orgnote-cli-sync-'));
  state = createCliState();
  vi.spyOn(state, 'setSyncedAt');
  write('stable.org', 'A');
  await state.setFile('/stable.org', {
    ...tracked,
    contentHash: await hashContent(Buffer.from('A')),
  });
  sync.syncChangesGet.mockResolvedValue(changes());
});

afterEach(() => rmSync(config.rootFolder, { recursive: true, force: true }));

test('syncFiles replans once with the latest bytes and checkpoints only the fresh plan', async () => {
  const freshTime = '2026-01-02T00:00:00Z';
  sync.syncChangesGet
    .mockResolvedValueOnce(changes())
    .mockResolvedValue(changes([], freshTime));
  write('edit.org', 'B');
  sync.uploadFile
    .mockImplementationOnce(async () => {
      write('edit.org', 'C');
      return acknowledged(1);
    })
    .mockResolvedValue(acknowledged(2));

  expect(await syncFiles(config)).toMatchObject({ uploaded: 1, errors: 0 });
  expect(sync.syncChangesGet).toHaveBeenCalledTimes(2);
  expect(sync.uploadFile).toHaveBeenLastCalledWith(
    'edit.org',
    expect.anything(),
    await hashContent(Buffer.from('C')),
    1,
    undefined
  );
  expect(state.setSyncedAt).toHaveBeenCalledTimes(1);
  expect(state.setSyncedAt).toHaveBeenCalledWith(['/stable.org'], freshTime);
});

test('syncFiles stops after a second stale observation without deleting or checkpointing', async () => {
  await state.setFile('/old.org', tracked);
  write('new.org', 'B');
  sync.uploadFile.mockImplementation(async () => {
    const version = sync.uploadFile.mock.calls.length;
    write('new.org', String(version));
    return acknowledged(version);
  });

  expect(await syncFiles(config)).toMatchObject({ errors: 1 });
  expect(sync.syncChangesGet).toHaveBeenCalledTimes(2);
  expect(sync.deleteFile).not.toHaveBeenCalled();
  expect(state.setSyncedAt).not.toHaveBeenCalled();
});

test('syncFiles defers both kinds of deletion after a failed upload and masks diagnostics', async () => {
  await state.setFile('/old.org', tracked);
  await state.setFile('/local.org', {
    ...tracked,
    contentHash: await hashContent(Buffer.from('X')),
  });
  write('local.org', 'X');
  write('private.org', 'B');
  sync.syncChangesGet.mockResolvedValue(
    changes([
      { path: '/local.org', version: 2, deleted: true, updatedAt: serverTime },
    ])
  );
  sync.uploadFile.mockRejectedValue(new Error('failed at /private.org'));

  expect(await syncFiles(config)).toMatchObject({ uploaded: 0, errors: 1 });
  expect(sync.syncChangesGet).toHaveBeenCalledTimes(1);
  expect(sync.deleteFile).not.toHaveBeenCalled();
  expect(readFileSync(join(config.rootFolder, 'local.org'), 'utf8')).toBe('X');
  expect(state.setSyncedAt).not.toHaveBeenCalled();
  expect(JSON.stringify(log.mock.calls)).not.toMatch(
    /private\.org|fake-account|orgnote-cli-sync-/
  );
});

test('syncFiles reports unresolved conflicts even when there are no operations', async () => {
  await state.setFile('/private.org', {
    ...tracked,
    status: 'conflict',
    conflictPath: '/private.sync-conflict-1-device.org',
  });

  expect(await syncFiles(config)).toMatchObject({
    errors: 1,
    uploaded: 0,
    unresolved: ['/private.org'],
    recoveryPaths: { '/private.org': '/private.sync-conflict-1-device.org' },
  });
  expect(state.setSyncedAt).not.toHaveBeenCalled();
  const messages = JSON.stringify(log.mock.calls);
  expect(messages).toMatch(/unresolved.*conflict/i);
  expect(messages).not.toMatch(/private|up to date/i);
});

test('syncFiles checkpoints an unchanged plan and propagates persistence failures', async () => {
  vi.mocked(state.setSyncedAt).mockRejectedValueOnce(
    new Error('checkpoint failed')
  );
  await expect(syncFiles(config)).rejects.toThrow('checkpoint failed');
  expect(state.setSyncedAt).toHaveBeenCalledWith(['/stable.org'], serverTime);
});

test('syncFiles deletes a held remote revision only after reviewing the exact plan', async () => {
  rmSync(join(config.rootFolder, 'stable.org'));
  const approve = vi.fn(async () => true);
  sync.deleteFile.mockResolvedValue(acknowledged(2));
  expect(await syncFiles(config)).toMatchObject({ errors: 1 });
  expect(sync.deleteFile).not.toHaveBeenCalled();
  expect(await syncFiles(config, approve)).toMatchObject({ errors: 0 });
  expect(approve).toHaveBeenCalledWith([{ path: '/stable.org', version: 1 }]);
  expect(sync.deleteFile).toHaveBeenCalledWith('/stable.org', 1, undefined);
});

const feed = (checkpoint: string, generation = 'gen1') => ({
  data: { data: { ...changes().data.data, generation, checkpoint } },
});

test('syncFiles retains the last successful checkpoint on upload failure', async () => {
  sync.syncChangesGet.mockResolvedValueOnce(feed('one')).mockResolvedValue(feed('two'));
  await syncFiles(config);
  write('new.org', 'B');
  sync.uploadFile.mockRejectedValue(new Error('offline'));
  expect(await syncFiles(config)).toMatchObject({ errors: 1 });
  expect(sync.uploadFile.mock.lastCall?.[4]).toBe('gen1');
  expect(await state.get()).toMatchObject({ generation: 'gen1', checkpoint: 'one' });
  expect(sync.syncChangesGet.mock.lastCall?.[3].headers['X-Sync-Checkpoint']).toBe('one');
});

test('syncFiles rejects a new generation after an interrupted first upload', async () => {
  write('new.org', 'B');
  sync.syncChangesGet.mockResolvedValueOnce(feed('one')).mockResolvedValue(feed('two', 'gen2'));
  sync.uploadFile.mockRejectedValue(new Error('offline'));
  await syncFiles(config);
  expect((await state.get()).generation).toBe('gen1');
  expect((await state.get()).checkpoint).toBeUndefined();
  await expect(syncFiles(config)).rejects.toThrow(/review/i);
  expect(sync.uploadFile).toHaveBeenCalledOnce();
  expect(sync.deleteFile).not.toHaveBeenCalled();
});

test('syncFiles retries unavailable snapshots independently of the note checkpoint', async () => {
  const conflicts = [{ id: 'a'.repeat(64), path: '/stable.org' }];
  sync.syncChangesGet.mockResolvedValue({ data: { data: { ...feed('next').data.data, conflicts } } });
  http.get.mockRejectedValue(new Error('offline'));
  for (const attempt of [1, 2]) {
    const result = await syncFiles(config);
    expect(result).toMatchObject({ errors: 0, replicationPending: true });
    expect(result.snapshots).toBeUndefined();
    expect(http.get).toHaveBeenCalledTimes(attempt);
    expect((await state.get()).checkpoint).toBe('next');
  }
  expect(JSON.stringify(log.mock.calls)).not.toMatch(/stable.org|up to date/i);
});

test('syncFiles warns about conflict markers without leaking paths or blocking upload', async () => {
  const text = '<<<<<<< HEAD\nprivate text\n=======\nother\n>>>>>>> branch';
  write('private.org', text);
  sync.uploadFile.mockResolvedValue(acknowledged(1));
  expect(await syncFiles(config)).toMatchObject({ uploaded: 1, errors: 0 });
  expect(sync.uploadFile.mock.calls[0][2]).toBe(await hashContent(Buffer.from(text)));
  const messages = JSON.stringify(log.mock.calls);
  expect(messages).toMatch(/unresolved merge markers/i);
  expect(messages).not.toContain('private');
});

test('syncFiles trusts unchanged stats only after a fully verified run', async () => {
  const { statSync, utimesSync } = await import('node:fs');
  sync.syncChangesGet.mockResolvedValue(changes());
  const file = join(config.rootFolder, 'stable.org');
  const old = new Date(Date.now() - 60_000);
  utimesSync(file, old, old);
  const { mtimeMs, size } = statSync(file);
  const stale = { ...tracked, mtime: mtimeMs, size, contentHash: await hashContent(Buffer.from('B')) };
  await state.setFile('/stable.org', stale);
  state.markVerified(Date.now());
  state.markVerified.mockClear();

  await syncFiles(config);
  expect(sync.uploadFile).not.toHaveBeenCalled();
  expect(state.markVerified).not.toHaveBeenCalled();

  vi.spyOn(state, 'verifiedAt').mockReturnValue(undefined);
  sync.uploadFile.mockResolvedValueOnce(acknowledged(2));
  await syncFiles(config);
  expect(sync.uploadFile).toHaveBeenCalledTimes(1);
  expect(state.markVerified).toHaveBeenCalledTimes(1);
});

test('syncFiles rehashes the whole vault on a stale retry even inside the trust window', async () => {
  state.markVerified(Date.now());
  state.markVerified.mockClear();
  sync.syncChangesGet.mockResolvedValue(changes());
  write('edit.org', 'B');
  sync.uploadFile
    .mockImplementationOnce(async () => {
      write('edit.org', 'C');
      return acknowledged(1);
    })
    .mockResolvedValue(acknowledged(2));

  expect(await syncFiles(config)).toMatchObject({ errors: 0 });
  expect(sync.syncChangesGet).toHaveBeenCalledTimes(2);
  expect(state.markVerified).toHaveBeenCalledTimes(1);
});

test('syncFiles keeps a possible edited rename source held after uploading the new path', async () => {
  rmSync(join(config.rootFolder, 'stable.org'));
  write('new.org', 'changed');
  sync.uploadFile.mockResolvedValue(acknowledged(1));
  expect(await syncFiles(config)).toMatchObject({ uploaded: 1, unresolved: ['/stable.org'] });
  expect(await syncFiles(config)).toMatchObject({ uploaded: 0, unresolved: ['/stable.org'] });
  expect(sync.deleteFile).not.toHaveBeenCalled();
});

test('syncFiles confirms the renamed file before deleting its previous remote name', async () => {
  rmSync(join(config.rootFolder, 'stable.org'));
  write('new.org', 'A');
  sync.uploadFile.mockResolvedValue(acknowledged(1));
  sync.deleteFile.mockResolvedValue(acknowledged(2));
  expect(await syncFiles(config)).toMatchObject({ uploaded: 1, deletedRemote: 1, errors: 0 });
  expect(sync.deleteFile).toHaveBeenCalledWith('/stable.org', 1, undefined);
  expect(sync.uploadFile.mock.invocationCallOrder[0]).toBeLessThan(sync.deleteFile.mock.invocationCallOrder[0]);
});

test('syncFiles preserves the source on the next run if a failed destination vanishes', async () => {
  rmSync(join(config.rootFolder, 'stable.org'));
  write('new.org', 'A');
  write('unrelated.org', 'other');
  sync.uploadFile.mockRejectedValue(new TypeError('offline'));
  await syncFiles(config);
  rmSync(join(config.rootFolder, 'new.org'));
  sync.uploadFile.mockResolvedValue(acknowledged(1));
  await syncFiles(config);
  expect((await state.getFile('/stable.org'))?.deletionHeld).toBe(true);
  expect(sync.deleteFile).not.toHaveBeenCalled();
});
