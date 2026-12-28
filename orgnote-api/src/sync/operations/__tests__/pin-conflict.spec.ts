import { expect, test, vi } from 'vitest';
import {
  recoverConflicts,
  ConflictStorageError,
  verifyConflict,
} from '../../conflict-store';
import { SyncConflictError } from '../../guard';
import { preserveConflict } from '../pin-conflict';
import { bytes, createContext, hash, path, remoteFile } from './fixtures';

const setup = async () => {
  const ctx = createContext();
  await ctx.track('base');
  const { contentHash } = await ctx.save('local');
  const file = await remoteFile('remote', contentHash);
  return { ctx, run: () => preserveConflict(file, bytes('remote'), ctx) };
};

test('preserveConflict survives losing the state index without copying notes into the vault', async () => {
  const { ctx, run } = await setup();
  vi.spyOn(ctx.state, 'setFile').mockRejectedValueOnce(new Error('full'));
  await expect(run()).rejects.toThrow('full');
  const [manifest] = await ctx.conflicts.list();
  expect(manifest).toMatchObject({
    path,
    base: { version: 1, hash: await hash('base') },
    remoteVersion: 2,
    status: 'open',
  });
  await recoverConflicts(ctx.state, ctx.conflicts);
  await expect(run()).rejects.toThrow(SyncConflictError);
  await ctx.save('later');
  expect(await ctx.conflicts.list()).toHaveLength(1);
  expect(await ctx.savedSide(manifest!.id, 'local')).toBe('local');
  expect(await ctx.savedSide(manifest!.id, 'remote')).toBe('remote');
  expect(ctx.fs.writeFile).not.toHaveBeenCalled();
  expect(await ctx.state.getFile(path)).toMatchObject({
    status: 'conflict',
    conflictId: manifest!.id,
  });
});

test('preserveConflict does not acknowledge failed snapshot storage', async () => {
  const { ctx, run } = await setup();
  vi.spyOn(ctx.conflicts, 'pin').mockRejectedValueOnce(new Error('full'));
  await expect(run()).rejects.toThrow('full');
  expect(await ctx.fs.readFile(path)).toBe('local');
  expect((await ctx.state.getFile(path))?.status).toBe('synced');
});

test('verifyConflict distinguishes an empty file from a deletion and rejects corruption', async () => {
  const ctx = createContext();
  const file = await remoteFile('');
  await expect(
    preserveConflict({ ...file, intent: 'delete-edit' }, bytes(''), ctx)
  ).rejects.toThrow(SyncConflictError);
  const [manifest] = await ctx.conflicts.list();
  const { id, binding } = manifest!;
  expect(manifest).toMatchObject({
    local: 'deleted',
    remote: { hash: await hash('') },
  });
  const record = await ctx.conflicts.read(id);
  await verifyConflict(record, binding, id);
  await expect(verifyConflict(record, 'other', id)).rejects.toThrow(
    ConflictStorageError
  );
  await expect(
    verifyConflict({ ...record, remote: bytes('changed') }, binding, id)
  ).rejects.toThrow(ConflictStorageError);
});

test('recoverConflicts quarantines a known path with damaged bytes without blocking other paths', async () => {
  const { ctx, run } = await setup();
  await expect(run()).rejects.toThrow(SyncConflictError);
  await ctx.state.clear();
  vi.spyOn(ctx.conflicts, 'read').mockRejectedValueOnce(
    new ConflictStorageError()
  );
  await recoverConflicts(ctx.state, ctx.conflicts);
  expect(await ctx.state.getFile(path)).toMatchObject({
    status: 'conflict',
    errorMessage: 'snapshot-damaged',
  });
  expect(await ctx.fs.readFile(path)).toBe('local');
});

test('preserveConflict confirms the server version instead of pinning when both sides are identical', async () => {
  const ctx = createContext();
  await ctx.track('base');
  const { contentHash } = await ctx.save('same');

  await preserveConflict(
    await remoteFile('same', contentHash),
    bytes('same'),
    ctx
  );

  expect(await ctx.conflicts.list()).toEqual([]);
  expect(await ctx.state.getFile(path)).toMatchObject({
    status: 'synced',
    version: 2,
    contentHash,
  });
  expect((await ctx.baseStore.get(path))?.version).toBe(2);
});
