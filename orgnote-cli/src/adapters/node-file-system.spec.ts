import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { readdirSync, readFileSync, chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'fs';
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
  ).rejects.toThrow(/^Cannot sync broken symlink$/);
});

test('readDir output stops the sync plan on a broken directory symlink', async () => {
  const externalPath = mkdtempSync(join(tmpdir(), 'orgnote-cli-external-'));
  writeFileSync(join(externalPath, 'todo.org'), '* TODO fake external task');
  symlinkSync(externalPath, join(rootPath, 'linked'));
  rmSync(externalPath, { recursive: true, force: true });

  await expect(
    planSync({ files: { '/linked/todo.org': SYNCED_FILE } })
  ).rejects.toThrow(/^Cannot sync broken symlink$/);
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

test('createNodeFileSystem rejects traversal, symlink escapes and reserved storage', async () => {
  const fs = createNodeFileSystem(rootPath);
  symlinkSync(tmpdir(), join(rootPath, 'outside'));
  for (const path of ['/../fake.org', '/outside/fake.org', '/.sync-state/fake.org', 'C:\\fake.org']) {
    await expect(fs.readFile(path)).rejects.toThrow();
    await expect(fs.writeFile(path, 'unsafe')).rejects.toThrow();
    await expect(fs.deleteFile(path)).rejects.toThrow();
    await expect(fs.rename('/notes/todo.org', path)).rejects.toThrow();
  }
  await expect(planSync()).rejects.toThrow();
  expect(await fs.readFile('/notes/todo.org')).toBe('* TODO fake task');
});

test('createNodeFileSystem preserves replaced and deleted versions outside the scan', async () => {
  const fs = createNodeFileSystem(rootPath);
  const path = '/notes/todo.org';
  const before = await fs.fileInfo(path);
  await fs.writeFile(path, '* TODO fake task');
  expect((await fs.fileInfo(path))?.mtime).toBe(before?.mtime);
  await fs.writeFile(path, 'edited');
  expect(await fs.readFile(path)).toBe('edited');
  await fs.deleteFile(path);
  const dir = join(rootPath, '.sync-state');
  const contents = readdirSync(dir).map((name) => readFileSync(join(dir, name, path), 'utf8'));
  expect(contents.sort()).toEqual(['* TODO fake task', 'edited']);
  expect((await planSync()).toUpload).toEqual([]);
});

test('createNodeFileSystem refuses an ambiguous spelling without overwriting', async () => {
  const fs = createNodeFileSystem(rootPath);
  await expect(fs.writeFile('/notes/TODO.org', 'other')).rejects.toThrow();
  expect(await fs.readFile('/notes/todo.org')).toBe('* TODO fake task');
});

test('createNodeFileSystem publishes new binary files and rejects redirected staging', async () => {
  const fs = createNodeFileSystem(rootPath);
  await fs.writeFile('/nested/new.bin', new Uint8Array([0, 255]));
  expect(Array.from(await fs.readFile('/nested/new.bin', 'binary'))).toEqual([0, 255]);
  rmSync(join(rootPath, '.sync-state'), { recursive: true });
  symlinkSync(tmpdir(), join(rootPath, '.sync-state'));
  await expect(fs.writeFile('/notes/todo.org', 'unsafe')).rejects.toThrow();
  expect(await fs.readFile('/notes/todo.org')).toBe('* TODO fake task');
});
