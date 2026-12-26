import 'fake-indexeddb/auto';
import { expect, test, vi } from 'vitest';
import { conflictId, ConflictStorageError, hashContent } from 'orgnote-api';
import { createDatabase } from '../repositories/create-database';
import { CONFLICT_STORES, createConflictStore } from './conflict-store';

test('createConflictStore pins immutable binary snapshots once across reopen and isolates profiles', async ({
  onTestFinished,
}) => {
  const { db, dropAll } = createDatabase(CONFLICT_STORES);
  onTestFinished(dropAll);
  const binding = 'a';
  const local = new Uint8Array([0, 255]);
  const data = {
    binding,
    path: '/note.org',
    remote: 'deleted',
    local: { hash: await hashContent(local) },
    reason: 'edit-delete',
    status: 'open',
  } as const;
  const id = await conflictId(data);
  const manifest = { ...data, id };
  const store = createConflictStore(db, binding);
  await store.pin({ manifest: { ...manifest, replica: true }, local });
  expect((await store.read(id)).manifest.replica).toBe(true);
  db.close();
  await db.open();
  await store.pin({ manifest, local });
  local.fill(1);
  expect(await store.list()).toEqual([manifest]);
  expect([...(await store.read(id)).local!]).toEqual([0, 255]);
  const other = createConflictStore(db, 'b');
  expect(await other.list()).toEqual([]);
  await expect(other.read(id)).rejects.toThrow(ConflictStorageError);
});

test('createConflictStore retains resolved bytes privately and expires only closed records', async ({
  onTestFinished,
}) => {
  const { db, dropAll } = createDatabase(CONFLICT_STORES);
  onTestFinished(dropAll);
  const store = createConflictStore(db, 'test');
  const local = new Uint8Array([1]);
  const data = {
    binding: 'test',
    path: '/a.org',
    status: 'open',
    reason: 'edit-delete',
    local: { hash: await hashContent(local) },
    remote: 'deleted',
  } as const;
  const id = await conflictId(data);
  await store.pin({ manifest: { ...data, id }, local });
  await store.close(id);
  expect((await store.read(id)).manifest.status).toBe('resolved');
  const later = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 31 * 86400000);
  onTestFinished(() => {
    later.mockRestore();
  });
  expect(await store.list()).toEqual([]);
  await expect(store.read(id)).rejects.toThrow(ConflictStorageError);
});
