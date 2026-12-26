import { afterEach, test, expect, vi } from 'vitest';
import os from 'node:os';
import { join } from 'node:path';
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
  statSync,
} from 'node:fs';
import { ConflictStorageError, conflictId, hashContent } from 'orgnote-api';
import { createFileConflictStore } from './conflict-store.js';

const binding = `v2-${'a'.repeat(64)}`;
const setup = async () => {
  const home = mkdtempSync(join(os.tmpdir(), 'orgnote-test-'));
  vi.spyOn(os, 'homedir').mockReturnValue(home);
  const root = join(home, 'notes');
  mkdirSync(root);
  const local = new Uint8Array([0, 255]);
  const data = {
    binding,
    path: '/test.org',
    local: { hash: await hashContent(local) },
    remote: 'deleted',
    reason: 'edit-delete',
    status: 'open',
  } as const;
  const id = await conflictId(data);
  return { home, root, id, record: { manifest: { ...data, id }, local } };
};
afterEach(() => vi.restoreAllMocks());

test('createFileConflictStore reopens one private snapshot, rejects tampering and never replaces it', async ({
  onTestFinished,
}) => {
  const { home, root, id, record } = await setup();
  onTestFinished(() => rmSync(home, { recursive: true, force: true }));
  const store = createFileConflictStore(binding, root);
  await store.pin({
    ...record,
    manifest: { ...record.manifest, replica: true },
  });
  expect((await store.read(id)).manifest.replica).toBe(true);
  const reopened = createFileConflictStore(binding, root);
  await reopened.pin(record);
  expect(await reopened.list()).toEqual([record.manifest]);
  expect([...(await reopened.read(id)).local!]).toEqual([0, 255]);
  const file = join(
    home,
    '.config',
    'orgnote',
    'conflicts',
    binding,
    id,
    'local.bin'
  );
  expect(statSync(file).mode & 0o777).toBe(0o600);
  writeFileSync(file, 'tampered');
  await expect(reopened.pin(record)).rejects.toThrow(ConflictStorageError);
  await expect(reopened.read('../other')).rejects.toThrow(ConflictStorageError);
});

test('createFileConflictStore refuses to write snapshots inside the synced root', async ({
  onTestFinished,
}) => {
  const { home, record } = await setup();
  onTestFinished(() => rmSync(home, { recursive: true, force: true }));
  await expect(
    createFileConflictStore(binding, home).pin(record)
  ).rejects.toThrow(ConflictStorageError);
});

test('createFileConflictStore avoids parsing damaged manifests already blocked by the sync index', async ({
  onTestFinished,
}) => {
  const { home, root, id, record } = await setup();
  onTestFinished(() => rmSync(home, { recursive: true, force: true }));
  const store = createFileConflictStore(binding, root);
  await store.pin(record);
  writeFileSync(
    join(home, '.config', 'orgnote', 'conflicts', binding, id, 'manifest.json'),
    'invalid'
  );
  expect(await store.list(new Set([id]))).toEqual([]);
  await expect(store.list()).rejects.toThrow();
});

test('createFileConflictStore retains closed alternatives for 30 days without re-opening them', async ({
  onTestFinished,
}) => {
  const { home, root, record, id } = await setup();
  onTestFinished(() => rmSync(home, { recursive: true, force: true }));
  const store = createFileConflictStore(binding, root);
  await store.pin(record);
  await store.close(id);
  expect(
    (await createFileConflictStore(binding, root).read(id)).manifest.status
  ).toBe('resolved');
  vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 31 * 86400000);
  expect(await store.list()).toEqual([]);
});
