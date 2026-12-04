import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { createMemorySyncState, createSyncPlan } from 'orgnote-api';
import type { SyncApi, SyncStateData } from 'orgnote-api';
import { createNodeFileSystem } from './node-file-system.js';

const EMACS_LOCK_TARGET = 'user@host.99999:1764670000';
const SYNCED_FILE = { mtime: 10, size: 10, version: 1, status: 'synced' as const };
const NO_EXECUTE_MODE = 0o600;
const NO_READ_MODE = 0o300;
const DEFAULT_DIRECTORY_MODE = 0o755;

let rootPath: string;

beforeEach(() => {
  rootPath = mkdtempSync(join(tmpdir(), 'orgnote-cli-fs-test-'));
  mkdirSync(join(rootPath, 'notes'));
  writeFileSync(join(rootPath, 'notes', 'todo.org'), '* TODO fake task');
});

afterEach(() => {
  chmodSync(join(rootPath, 'notes'), DEFAULT_DIRECTORY_MODE);
  rmSync(rootPath, { recursive: true, force: true });
});

const readNames = async (path: string): Promise<string[]> => {
  const entries = await createNodeFileSystem(rootPath).readDir(path);
  return entries.map((entry) => entry.name).sort();
};

const createEmptySyncApi = (): SyncApi =>
  ({
    syncChangesGet: vi.fn(async () => ({
      data: { data: { changes: [], hasMore: false, serverTime: '2024-01-01T00:00:00Z' } },
    })),
  }) as unknown as SyncApi;

const planSync = (initialState: Partial<SyncStateData> = {}) =>
  createSyncPlan({
    fs: createNodeFileSystem(rootPath),
    api: createEmptySyncApi(),
    state: createMemorySyncState(initialState),
    rootPath: '/',
  });

test('readDir marks dangling symlinks as broken links', async () => {
  symlinkSync(EMACS_LOCK_TARGET, join(rootPath, 'notes', '.#todo.org'));

  const entries = await createNodeFileSystem(rootPath).readDir('/notes');

  expect(entries.find((entry) => entry.name === '.#todo.org')).toMatchObject({
    path: '/notes/.#todo.org',
    isBrokenLink: true,
  });
});

test('readDir output keeps emacs lock files out of the sync plan', async () => {
  symlinkSync(EMACS_LOCK_TARGET, join(rootPath, 'notes', '.#todo.org'));

  const plan = await planSync();

  expect(plan.toUpload.map((file) => file.path)).toEqual(['/notes/todo.org']);
});

test('readDir output stops the sync plan on a broken file symlink', async () => {
  symlinkSync(join(rootPath, 'missing-drive', 'alias.org'), join(rootPath, 'notes', 'alias.org'));

  await expect(
    planSync({ files: { '/notes/alias.org': SYNCED_FILE } })
  ).rejects.toThrow('Cannot sync broken symlink: /notes/alias.org');
});

test('readDir output stops the sync plan on a broken directory symlink', async () => {
  const externalPath = mkdtempSync(join(tmpdir(), 'orgnote-cli-external-'));
  writeFileSync(join(externalPath, 'todo.org'), '* TODO fake external task');
  symlinkSync(externalPath, join(rootPath, 'linked'));
  rmSync(externalPath, { recursive: true, force: true });

  await expect(
    planSync({ files: { '/linked/todo.org': SYNCED_FILE } })
  ).rejects.toThrow('Cannot sync broken symlink: /linked');
});

test('readDir keeps symlinks that point to existing files', async () => {
  symlinkSync(join(rootPath, 'notes', 'todo.org'), join(rootPath, 'notes', 'link.org'));

  expect(await readNames('/notes')).toEqual(['link.org', 'todo.org']);
});

test('readDir rethrows when entries cannot be accessed', async () => {
  chmodSync(join(rootPath, 'notes'), NO_EXECUTE_MODE);

  await expect(readNames('/notes')).rejects.toMatchObject({ code: 'EACCES' });
});

test('readDir rethrows when the directory cannot be read', async () => {
  chmodSync(join(rootPath, 'notes'), NO_READ_MODE);

  await expect(readNames('/notes')).rejects.toMatchObject({ code: 'EACCES' });
});

test('readDir rethrows when the directory is missing', async () => {
  await expect(readNames('/missing')).rejects.toMatchObject({ code: 'ENOENT' });
});
