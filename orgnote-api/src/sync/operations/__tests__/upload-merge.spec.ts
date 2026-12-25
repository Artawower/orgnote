import { expect, test } from 'vitest';
import { SyncConflictError, SyncReplanError } from '../../guard';
import { processUpload } from '../upload';
import {
  bytes,
  configPath,
  conflict,
  createContext,
  hash,
  notFound,
  path,
} from './fixtures';

const base = 'one\nmiddle\nthree';
const local = 'ONE\nmiddle\nthree';
const remote = 'one\nmiddle\nTHREE';
const merged = 'ONE\nmiddle\nTHREE';

const setupMerge = async () => {
  const ctx = createContext();
  await ctx.track(base);
  const file = await ctx.save(local);
  ctx.executor.upload.mockResolvedValueOnce(conflict);
  ctx.executor.fetchContent.mockResolvedValue(bytes(remote));
  return { ctx, file };
};

test('processUpload retries a trusted three-way merge against the fetched version before replacing local bytes', async () => {
  const { ctx, file } = await setupMerge();
  ctx.executor.upload.mockImplementationOnce(async () => {
    expect(await ctx.fs.readFile(path)).toBe(local);
    return { status: 'ok', version: 3 };
  });
  await processUpload(file, ctx);
  expect(ctx.executor.fetchContent).toHaveBeenCalledWith(
    expect.objectContaining({ path, version: 2 })
  );
  expect(ctx.executor.upload).toHaveBeenNthCalledWith(
    1,
    expect.objectContaining({ content: bytes(local) }),
    1
  );
  const contentHash = await hash(merged);
  const content = bytes(merged);
  expect(ctx.executor.upload).toHaveBeenNthCalledWith(
    2,
    expect.objectContaining({ content, contentHash }),
    2
  );
  expect(await ctx.fs.readFile(path)).toBe(merged);
  expect(await ctx.state.getFile(path)).toMatchObject({
    status: 'synced',
    version: 3,
    contentHash,
  });
  expect(await ctx.baseStore.get(path)).toMatchObject({
    version: 3,
    content,
    contentHash,
  });
});

test('processUpload stops on a second conflict without installing an unacknowledged merge', async () => {
  const { ctx, file } = await setupMerge();
  ctx.executor.upload.mockResolvedValueOnce({
    status: 'conflict',
    serverVersion: 3,
  });
  await expect(processUpload(file, ctx)).rejects.toThrow(SyncReplanError);
  expect(ctx.executor.upload).toHaveBeenCalledTimes(2);
  expect(ctx.fs.writeFile).not.toHaveBeenCalled();
  expect(await ctx.fs.readFile(path)).toBe(local);
  expect(await ctx.baseStore.get(path)).toMatchObject({
    version: 1,
    content: bytes(base),
  });
});

test('processUpload adopts identical server bytes after 409 without retrying or touching mtime', async () => {
  const { ctx, file } = await setupMerge();
  ctx.executor.fetchContent.mockResolvedValue(bytes(local));
  await processUpload(file, ctx);
  expect(ctx.executor.upload).toHaveBeenCalledTimes(1);
  expect(ctx.fs.writeFile).not.toHaveBeenCalled();
  expect((await ctx.fs.fileInfo(path))?.mtime).toBe(file.mtime);
  expect(await ctx.state.getFile(path)).toMatchObject({
    version: 2,
    status: 'synced',
  });
  expect(await ctx.baseStore.get(path)).toMatchObject({
    version: 2,
    content: bytes(local),
  });
});

test('processUpload does not restore stale bytes after a merge GET returns 404', async () => {
  const { ctx, file } = await setupMerge();
  const error = notFound();
  ctx.executor.fetchContent.mockImplementationOnce(async () => {
    await ctx.save('new edit');
    throw error;
  });
  await expect(processUpload(file, ctx)).rejects.toBe(error);
  expect(ctx.executor.upload).toHaveBeenCalledTimes(1);
  expect(ctx.fs.writeFile).not.toHaveBeenCalled();
  expect(await ctx.fs.readFile(path)).toBe('new edit');
  expect(await ctx.state.getFile(path)).toMatchObject({
    version: 1,
    contentHash: await hash(base),
  });
});

test('processUpload rechecks disk after merge GET before retrying', async () => {
  const { ctx, file } = await setupMerge();
  ctx.executor.fetchContent.mockImplementationOnce(async () => {
    await ctx.save('newer');
    return bytes(remote);
  });
  await expect(processUpload(file, ctx)).rejects.toThrow(SyncReplanError);
  expect(ctx.executor.upload).toHaveBeenCalledTimes(1);
  expect(await ctx.fs.readFile(path)).toBe('newer');
});

test.each(['missing', 'stale', 'overlapping'])(
  'processUpload preserves both alternatives for a %s merge base or edit',
  async (reason) => {
    const { ctx, file } = await setupMerge();
    if (reason === 'missing') await ctx.baseStore.remove(path);
    if (reason === 'stale')
      await ctx.baseStore.set(path, {
        ...(await ctx.baseStore.get(path))!,
        version: 0,
      });
    const alternative =
      reason === 'overlapping' ? 'first\nmiddle\nthree' : remote;
    ctx.executor.fetchContent.mockResolvedValue(bytes(alternative));
    await expect(processUpload(file, ctx)).rejects.toThrow(SyncConflictError);
    const stored = await ctx.state.getFile(path);
    expect(stored).toMatchObject({
      status: 'conflict',
      version: 1,
      conflictVersion: 2,
    });
    expect(await ctx.savedSide(stored!.conflictId!, 'remote')).toBe(alternative);
    expect(await ctx.fs.readFile(path)).toBe(local);
    await expect(processUpload(file, ctx)).rejects.toThrow(SyncReplanError);
    expect(ctx.executor.upload).toHaveBeenCalledTimes(1);
  }
);

test.each(['no store', 'initial sync', 'ambiguous merge'])(
  'processUpload keeps local config active and preserves remote config without retry: %s',
  async (scenario) => {
    const ctx = createContext();
    const tracked = scenario === 'ambiguous merge';
    const config = (value: string) => `[network]\napiUrl = "${value}"\n`;
    if (tracked) await ctx.track(config('base'), configPath);
    const file = await ctx.save(config('local'), tracked ? 1 : 0, configPath);
    ctx.executor.upload.mockResolvedValue(conflict);
    ctx.executor.fetchContent.mockResolvedValue(bytes(config('remote')));
    const context =
      scenario === 'no store' ? { ...ctx, baseStore: undefined } : ctx;
    await expect(processUpload(file, context)).rejects.toThrow(
      SyncConflictError
    );
    expect(ctx.executor.upload).toHaveBeenCalledTimes(1);
    const stored = await ctx.state.getFile(configPath);
    expect(stored).toMatchObject({ status: 'conflict', conflictVersion: 2 });
    expect(await ctx.savedSide(stored!.conflictId!, 'remote')).toBe(config('remote'));
    expect(await ctx.fs.readFile(configPath)).toBe(config('local'));
  }
);

test('processUpload records a server tombstone returned by PUT without a second GET or resurrection', async () => {
  const ctx = createContext();
  await ctx.track();
  const file = await ctx.save('edit');
  ctx.executor.upload.mockResolvedValue({ ...conflict, deleted: true });
  await expect(processUpload(file, ctx)).rejects.toThrow(SyncConflictError);
  expect(ctx.executor.fetchContent).not.toHaveBeenCalled();
  expect(ctx.executor.upload).toHaveBeenCalledOnce();
  expect(await ctx.fs.readFile(path)).toBe('edit');
  expect(await ctx.state.getFile(path)).toMatchObject({
    status: 'conflict',
    errorMessage: 'edit-delete',
    conflictVersion: 2,
  });
});

test('processUpload never installs a merge on a stale acknowledgement', async () => {
  const { ctx, file } = await setupMerge();
  ctx.executor.upload.mockResolvedValueOnce({ status: 'ok', version: 2 });
  await expect(processUpload(file, ctx)).rejects.toThrow(
    'Invalid sync acknowledgement'
  );
  expect(await ctx.fs.readFile(path)).toBe(local);
  expect(await ctx.baseStore.get(path)).toMatchObject({
    version: 1,
    content: bytes(base),
  });
});

test.each([0, 2])('processUpload reports a missing or regressed remote version %i after 409 without restoring it', async serverVersion => {
  const ctx = createContext();
  const previous = await ctx.track(base);
  await ctx.state.setFile(path, { ...previous, version: 5 });
  ctx.executor.upload.mockResolvedValueOnce({ ...conflict, serverVersion });
  await expect(processUpload(await ctx.save(local, 5), ctx)).rejects.toThrow(SyncConflictError);
  const stored = await ctx.state.getFile(path);
  expect(stored).toMatchObject({ version: 5, status: 'conflict', errorMessage: 'unknown-lineage' });
  expect(await ctx.savedSide(stored!.conflictId!, 'local')).toBe(local);
  await expect(processUpload(await ctx.save(local, 5), ctx)).rejects.toThrow(SyncReplanError);
  expect(ctx.executor.fetchContent).not.toHaveBeenCalled();
  expect(ctx.executor.upload).toHaveBeenCalledOnce();
  expect(await ctx.fs.readFile(path)).toBe(local);
});
