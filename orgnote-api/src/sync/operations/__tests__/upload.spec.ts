import { expect, test } from 'vitest';
import { SyncReplanError } from '../../guard';
import { createPlan } from '../../plan';
import { processDownload } from '../download';
import { processUpload } from '../upload';
import { bytes, createContext, hash, path, remoteFile } from './fixtures';

test('processUpload confirms only B when C is saved during PUT, then uploads C', async () => {
  const ctx = createContext();
  const previous = await ctx.track();
  const file = await ctx.save('B');
  const next = { path, size: 1, mtime: 2, contentHash: await hash('C') };
  ctx.executor.upload.mockImplementationOnce(async (sent) => {
    expect(sent).toMatchObject({
      content: bytes('B'),
      contentHash: file.contentHash,
    });
    expect(ctx.fs.readFile).toHaveBeenCalledTimes(1);
    expect(await ctx.state.getFile(path)).toEqual({
      ...previous,
      attemptedHash: file.contentHash,
    });
    expect(await ctx.baseStore.get(path)).toMatchObject({
      version: 1,
      content: bytes('A'),
    });
    await ctx.save('C');
    return { status: 'ok', version: 2 };
  });
  await expect(processUpload(file, ctx)).rejects.toThrow(SyncReplanError);
  const confirmed = { version: 2, contentHash: file.contentHash };
  expect(await ctx.state.getFile(path)).toMatchObject({
    ...confirmed,
    status: 'synced',
  });
  expect(await ctx.baseStore.get(path)).toMatchObject({
    ...confirmed,
    content: bytes('B'),
  });
  expect(await ctx.fs.readFile(path)).toBe('C');
  const plan = createPlan({
    stateData: await ctx.state.get(),
    serverTime: ctx.serverTime,
    localFiles: [next],
    remoteFiles: [await remoteFile('B')],
    deletedLocally: [],
  });
  ctx.executor.upload.mockResolvedValueOnce({ status: 'ok', version: 3 });
  await processUpload(plan.toUpload[0], ctx);
  expect(ctx.executor.upload).toHaveBeenLastCalledWith(
    expect.objectContaining({ content: bytes('C') }),
    2
  );
  expect(await ctx.baseStore.get(path)).toMatchObject({
    version: 3,
    content: bytes('C'),
  });
});

test('processUpload creates a new empty file conditionally without a base store', async () => {
  const ctx = createContext();
  const file = await ctx.save('', 0);
  ctx.executor.upload.mockResolvedValue({ status: 'ok', version: 1 });
  await processUpload(file, { ...ctx, baseStore: undefined });
  expect(ctx.executor.upload).toHaveBeenCalledWith(
    expect.objectContaining({ content: bytes('') }),
    0
  );
  expect(await ctx.state.getFile(path)).toEqual({
    mtime: file.mtime,
    size: 0,
    contentHash: file.contentHash,
    version: 1,
    syncedAt: ctx.serverTime,
    status: 'synced',
  });
});

test('processUpload rejects stale observations and missing hashes before sending', async () => {
  const ctx = createContext();
  const previous = await ctx.track();
  const file = await ctx.save('B');
  const stale = [
    { ...file, contentHash: undefined },
    { ...file, expectedVersion: 0 },
  ];
  for (const plan of stale)
    await expect(processUpload(plan, ctx)).rejects.toThrow(SyncReplanError);
  await ctx.save('C');
  await expect(processUpload(file, ctx)).rejects.toThrow(SyncReplanError);
  await ctx.fs.deleteFile(path);
  await expect(processUpload(file, ctx)).rejects.toThrow(SyncReplanError);
  expect(ctx.executor.upload).not.toHaveBeenCalled();
  expect(await ctx.state.getFile(path)).toEqual(previous);
});

test('processUpload defers dirty editors and stale vaults before PUT', async () => {
  const ctx = createContext();
  const file = await ctx.save('B', 0);
  await expect(
    processUpload(file, { ...ctx, isDirtyFile: () => true })
  ).rejects.toThrow(SyncReplanError);
  await expect(
    processUpload(file, { ...ctx, isCurrent: () => false })
  ).rejects.toThrow(SyncReplanError);
  expect(ctx.executor.upload).not.toHaveBeenCalled();
  expect(await ctx.state.getFile(path)).toBeNull();
});

test('processUpload retains the confirmed base on a lost reply and recovers B without overwriting C', async () => {
  const ctx = createContext();
  const previous = await ctx.track();
  const file = await ctx.save('B');
  ctx.executor.upload.mockRejectedValue(new Error('network failure'));
  await expect(processUpload(file, ctx)).rejects.toThrow('network failure');
  expect(await ctx.state.getFile(path)).toEqual({
    ...previous,
    attemptedHash: file.contentHash,
  });
  expect(await ctx.baseStore.get(path)).toMatchObject({
    version: 1,
    content: bytes('A'),
  });
  const local = await ctx.save('C');
  const plan = createPlan({
    stateData: await ctx.state.get(),
    serverTime: ctx.serverTime,
    localFiles: [local],
    remoteFiles: [await remoteFile('B')],
    deletedLocally: [],
  });
  ctx.executor.fetchContent.mockResolvedValue(bytes('B'));
  await expect(processDownload(plan.toDownload[0], ctx)).rejects.toThrow(
    SyncReplanError
  );
  expect(await ctx.fs.readFile(path)).toBe('C');
  expect(ctx.fs.writeFile).not.toHaveBeenCalled();
  expect(await ctx.baseStore.get(path)).toMatchObject({
    version: 2,
    content: bytes('B'),
  });
  expect(await ctx.state.getFile(path)).not.toHaveProperty('attemptedHash');
  expect(ctx.executor.upload).toHaveBeenCalledTimes(1);
});

test('processUpload removes an obsolete base if persisting acknowledged bytes fails', async () => {
  const ctx = createContext();
  await ctx.track();
  const file = await ctx.save('B');
  ctx.executor.upload.mockResolvedValue({ status: 'ok', version: 2 });
  ctx.baseStore.set.mockRejectedValueOnce(new Error('disk full'));
  await expect(processUpload(file, ctx)).rejects.toThrow('disk full');
  expect(await ctx.baseStore.get(path)).toBeNull();
  expect(await ctx.state.getFile(path)).toMatchObject({
    version: 2,
    contentHash: file.contentHash,
  });
});

test('processUpload rejects invalid acknowledgements without advancing the confirmed base', async () => {
  const ctx = createContext();
  await ctx.track();
  ctx.executor.upload.mockResolvedValue({ status: 'ok', version: 0 });
  await expect(processUpload(await ctx.save('B'), ctx)).rejects.toThrow(
    'Invalid sync acknowledgement'
  );
  expect(await ctx.baseStore.get(path)).toMatchObject({
    version: 1,
    content: bytes('A'),
  });
  expect(await ctx.state.getFile(path)).toMatchObject({
    version: 1,
    contentHash: await hash('A'),
  });
});
