import { expect, test } from 'vitest';
import type { DiskFile, FileSystem } from '../../models/file-system';
import { createSyncPathIgnore, scanLocalFiles } from '../scan';

const createDiskFile = (
  path: string,
  overrides: Partial<DiskFile> = {}
): DiskFile => ({
  name: path.split('/').pop() ?? path,
  path,
  type: 'file',
  size: 10,
  mtime: 10,
  ...overrides,
});

const createFs = (entries: DiskFile[]): FileSystem =>
  ({ readDir: async () => entries }) as unknown as FileSystem;

const shouldIgnorePath = createSyncPathIgnore();

test('createSyncPathIgnore ignores emacs lock files', () => {
  expect(shouldIgnorePath('/notes/.#todo.org')).toBe(true);
});

test('createSyncPathIgnore ignores emacs autosave files', () => {
  expect(shouldIgnorePath('/notes/#todo.org#')).toBe(true);
});

test('createSyncPathIgnore ignores emacs backup files', () => {
  expect(shouldIgnorePath('/notes/todo.org~')).toBe(true);
});

test('createSyncPathIgnore keeps notes with similar names', () => {
  expect(shouldIgnorePath('/notes/todo.org')).toBe(false);
  expect(shouldIgnorePath('/notes/#tag-list.org')).toBe(false);
  expect(shouldIgnorePath('/notes/C#.org')).toBe(false);
  expect(shouldIgnorePath('/notes/~draft.org')).toBe(false);
});

test('createSyncPathIgnore ignores files inside an ignored directory', () => {
  expect(shouldIgnorePath('/project~/todo.org')).toBe(true);
  expect(shouldIgnorePath('/node_modules/pkg/readme.org')).toBe(true);
});

test('createSyncPathIgnore ignores files inside user ignored directories', () => {
  const shouldIgnoreUserPath = createSyncPathIgnore(['drafts', 'docs/private']);

  expect(shouldIgnoreUserPath('/drafts/a.org')).toBe(true);
  expect(shouldIgnoreUserPath('/docs/private/nested/a.org')).toBe(true);
  expect(shouldIgnoreUserPath('/docs/public/a.org')).toBe(false);
});

test('scanLocalFiles skips ignored broken links such as emacs lock files', async () => {
  const fs = createFs([
    createDiskFile('/.#todo.org', { isBrokenLink: true }),
    createDiskFile('/todo.org'),
  ]);

  const files = await scanLocalFiles(fs, '/');

  expect(files.map((file) => file.path)).toEqual(['/todo.org']);
});

test('scanLocalFiles fails on a broken link that is not ignored', async () => {
  const fs = createFs([createDiskFile('/alias.org', { isBrokenLink: true })]);

  await expect(scanLocalFiles(fs, '/')).rejects.toThrow(
    'Cannot sync broken symlink'
  );
});

test('scanLocalFiles rejects duplicate entries instead of silently choosing one', async () => {
  const file = createDiskFile('/note.org');
  await expect(scanLocalFiles(createFs([file, file]), '/')).rejects.toThrow(
    'Ambiguous'
  );
});

test('scanLocalFiles rejects paths outside the listed directory', async () => {
  const fs = createFs([createDiskFile('/other/note.org')]);
  await expect(scanLocalFiles(fs, '/notes')).rejects.toThrow(
    'Invalid sync path'
  );
});
