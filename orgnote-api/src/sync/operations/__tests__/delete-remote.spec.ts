import { expect, test } from 'vitest';
import { SyncReplanError } from '../../guard';
import { processDeleteLocal } from '../delete-local';
import { processDeleteRemote } from '../delete-remote';
import { conflict, createContext, notFound, path } from './fixtures';

const deletion = { path, version: 1 };

test('processDeleteRemote sends the planned version and remembers an acknowledged tombstone', async () => {
  const ctx = createContext();
  await ctx.track();
  ctx.executor.deleteRemote.mockResolvedValue({ status: 'ok', version: 2 });
  await processDeleteRemote(deletion, ctx);
  expect(ctx.executor.deleteRemote).toHaveBeenCalledWith(path, 1);
  expect(await ctx.state.getFile(path)).toMatchObject({
    version: 2,
    deleted: true,
  });
  expect(await ctx.baseStore.get(path)).toBeNull();
  await expect(processDeleteRemote(deletion, ctx)).rejects.toThrow(
    SyncReplanError
  );
  expect(ctx.executor.deleteRemote).toHaveBeenCalledTimes(1);
});

test('processDeleteRemote refuses unknown, stale and recreated files', async () => {
  const ctx = createContext();
  await expect(processDeleteRemote(deletion, ctx)).rejects.toThrow(
    SyncReplanError
  );
  await ctx.track();
  for (const version of [0, 2]) {
    await expect(processDeleteRemote({ path, version }, ctx)).rejects.toThrow(
      SyncReplanError
    );
  }
  await ctx.save('recreated');
  await expect(processDeleteRemote(deletion, ctx)).rejects.toThrow(
    SyncReplanError
  );
  expect(ctx.executor.deleteRemote).not.toHaveBeenCalled();
});

test('processDeleteRemote preserves the base on 409, 404 and invalid acknowledgements', async () => {
  const ctx = createContext();
  const previous = await ctx.track();
  const error = notFound();
  ctx.executor.deleteRemote
    .mockResolvedValueOnce(conflict)
    .mockRejectedValueOnce(error)
    .mockResolvedValueOnce({ status: 'ok', version: 1 });
  await expect(processDeleteRemote(deletion, ctx)).rejects.toThrow(
    SyncReplanError
  );
  await expect(processDeleteRemote(deletion, ctx)).rejects.toBe(error);
  await expect(processDeleteRemote(deletion, ctx)).rejects.toThrow(
    'Invalid deletion acknowledgement'
  );
  expect(await ctx.state.getFile(path)).toEqual(previous);
  expect(await ctx.baseStore.get(path)).not.toBeNull();
});

test('processDeleteLocal archives only unchanged bytes and preserves newer local edits', async () => {
  const ctx = createContext();
  const { contentHash } = await ctx.track();
  const file = { path, version: 2, localHash: contentHash };
  await ctx.save('new');
  await expect(processDeleteLocal(file, ctx)).rejects.toThrow(SyncReplanError);
  expect(await ctx.fs.readFile(path)).toBe('new');
  await ctx.save('A');
  await processDeleteLocal(file, ctx);
  expect(ctx.fs.rename).toHaveBeenCalledWith(
    path,
    expect.stringContaining('.sync-prior-')
  );
  expect(await ctx.fs.fileInfo(path)).toBeUndefined();
  expect(await ctx.state.getFile(path)).toMatchObject({
    version: 2,
    deleted: true,
  });
});

test('processDeleteRemote and processDeleteLocal refuse previously queued deletions after a hold', async () => {
  const ctx = createContext();
  const { contentHash } = await ctx.track();
  await ctx.state.holdDeletions([path]);
  await expect(processDeleteRemote(deletion, ctx)).rejects.toThrow(
    SyncReplanError
  );
  await ctx.save('A');
  await expect(
    processDeleteLocal({ path, version: 2, localHash: contentHash }, ctx)
  ).rejects.toThrow(SyncReplanError);
  expect(ctx.executor.deleteRemote).not.toHaveBeenCalled();
  expect(ctx.fs.rename).not.toHaveBeenCalled();
});

test('processDeleteRemote checks for recreation even after explicit review', async () => {
  const ctx = createContext();
  await ctx.track();
  await ctx.state.holdDeletions([path]);
  const reviewed = { ...deletion, reviewed: true };
  await ctx.save('new');
  await expect(processDeleteRemote(reviewed, ctx)).rejects.toThrow(SyncReplanError);
  expect(ctx.executor.deleteRemote).not.toHaveBeenCalled();
  await ctx.fs.deleteFile(path);
  ctx.executor.deleteRemote.mockResolvedValue({ status: 'ok', version: 2 });
  await processDeleteRemote(reviewed, ctx);
  expect(await ctx.state.getFile(path)).toMatchObject({ version: 2, deleted: true });
  expect(await ctx.state.getFile(path)).not.toHaveProperty('deletionHeld');
});

test('processDeleteRemote requires the matching destination acknowledgement before removing a move source', async () => {
  const ctx = createContext();
  const source = await ctx.track();
  const move = { ...deletion, movedTo: '/new.org' };
  await expect(processDeleteRemote(move, ctx)).rejects.toThrow(SyncReplanError);
  await ctx.track('changed', move.movedTo);
  await expect(processDeleteRemote(move, ctx)).rejects.toThrow(SyncReplanError);
  expect(ctx.executor.deleteRemote).not.toHaveBeenCalled();
  await ctx.state.setFile(move.movedTo, source);
  await ctx.save('A', 1, move.movedTo);
  ctx.executor.deleteRemote.mockResolvedValue({ status: 'ok', version: 2 });
  await processDeleteRemote(move, ctx);
  expect(ctx.executor.deleteRemote).toHaveBeenCalledWith(path, 1);
});

test('processDeleteLocal keeps the original when a downloaded move target changes', async () => {
  const ctx = createContext();
  const source = await ctx.track();
  const move = { path, version: 2, localHash: source.contentHash, movedTo: '/new.org' };
  await ctx.save('A');
  await ctx.track('A', move.movedTo);
  await ctx.save('changed', 1, move.movedTo);
  await expect(processDeleteLocal(move, ctx)).rejects.toThrow(SyncReplanError);
  expect(await ctx.fs.readFile(path)).toBe('A');
  await ctx.save('A', 1, move.movedTo);
  await processDeleteLocal(move, ctx);
  expect(await ctx.fs.fileInfo(path)).toBeUndefined();
});

test('processDeleteLocal can acknowledge both paths absent after an interrupted move', async () => {
  const ctx = createContext();
  const source = await ctx.track();
  await ctx.state.setFile(path, { ...source, pendingMoveTo: '/new.org' });
  await processDeleteLocal({ path, version: 2 }, ctx);
  expect(await ctx.state.getFile(path)).toMatchObject({ deleted: true, version: 2 });
});
