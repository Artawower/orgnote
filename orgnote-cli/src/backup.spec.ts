import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, test, vi } from 'vitest';
import { zip } from 'zip-a-folder';
import { backupDirectory } from './backup.js';

vi.mock('zip-a-folder', async (load) => {
  const actual = await load<typeof import('zip-a-folder')>();
  return { zip: vi.fn(actual.zip) };
});

const home = mkdtempSync(join(tmpdir(), 'orgnote-backup-'));
const root = join(home, 'notes');
const backup = join(home, 'archives');

function setup() {
  mkdirSync(root, { recursive: true });
  mkdirSync(backup);
  writeFileSync(join(root, 'note.org'), 'fake');
}

afterEach(() => rmSync(home, { recursive: true, force: true }));

test('backupDirectory retains only the configured number of its own completed archives', async () => {
  setup();
  writeFileSync(join(backup, 'unrelated.zip'), 'private');
  await backupDirectory(root, backup, 1);
  const first = readdirSync(backup).find((file) => file.startsWith('orgnote-'));
  await backupDirectory(root, backup, 1);
  const files = readdirSync(backup);
  expect(files).toHaveLength(2);
  expect(files).toContain('unrelated.zip');
  expect(files).not.toContain(first);
});

test('backupDirectory leaves prior archives intact when staging fails', async () => {
  setup();
  await backupDirectory(root, backup, 1);
  const before = readdirSync(backup);
  vi.mocked(zip).mockRejectedValueOnce(new Error('disk full'));
  await expect(backupDirectory(root, backup, 1)).rejects.toThrow('disk full');
  expect(readdirSync(backup)).toEqual(before);
});

test('backupDirectory does not create archives for a zero count', async () => {
  setup();
  await backupDirectory(root, backup, 0);
  expect(readdirSync(backup)).toEqual([]);
});
