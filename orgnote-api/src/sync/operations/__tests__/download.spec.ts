import { expect, test } from 'vitest';
import { SyncConflictError, SyncReplanError } from '../../guard';
import { processDownload } from '../download';
import { bytes, createContext, path, remoteFile } from './fixtures';

test('processDownload validates and installs a new file, then adopts identical bytes without touching mtime', async () => {
  const ctx = createContext();
  const remote = await remoteFile('B');
  ctx.executor.fetchContent.mockResolvedValue(bytes('B'));
  await processDownload(remote, ctx);
  const original = await ctx.fs.fileInfo(path);
  expect(await ctx.fs.readFile(path)).toBe('B');
  await processDownload(
    { ...remote, version: 3, localHash: remote.contentHash },
    ctx
  );
  expect(await ctx.fs.fileInfo(path)).toEqual(original);
  expect(ctx.executor.fetchContent).toHaveBeenCalledTimes(1);
  expect(await ctx.baseStore.get(path)).toMatchObject({
    version: 3,
    content: bytes('B'),
  });
});

test('processDownload refuses a different revision before staging', async () => {
  const ctx = createContext();
  ctx.executor.fetchContent.mockResolvedValue(bytes('C'));
  await expect(processDownload(await remoteFile('B'), ctx)).rejects.toThrow(
    SyncReplanError
  );
  expect(ctx.fs.writeFile).not.toHaveBeenCalled();
  expect(await ctx.state.getFile(path)).toBeNull();
});

test.each(['edit', 'dirty', 'switch'])(
  'processDownload protects a concurrent %s during GET',
  async (change) => {
    const ctx = createContext();
    const previous = await ctx.track();
    const local = await ctx.save('A');
    let pending = false;
    ctx.executor.fetchContent.mockImplementation(async () => {
      pending = true;
      if (change === 'edit') await ctx.save('C');
      return bytes('B');
    });
    const remote = await remoteFile('B', local.contentHash);
    await expect(
      processDownload(remote, {
        ...ctx,
        isDirtyFile: () => pending && change === 'dirty',
        isCurrent: () => !pending || change !== 'switch',
      })
    ).rejects.toThrow(SyncReplanError);
    expect(await ctx.fs.readFile(path)).toBe(change === 'edit' ? 'C' : 'A');
    expect(await ctx.state.getFile(path)).toEqual(previous);
    expect(ctx.fs.rename).not.toHaveBeenCalled();
  }
);

test.each(['edit-delete', 'delete-edit'] as const)(
  'processDownload preserves the surviving side of %s',
  async (intent) => {
    const ctx = createContext();
    await ctx.track();
    const deleted = intent === 'edit-delete';
    const local = deleted ? await ctx.save('local') : undefined;
    const file = await remoteFile('remote', local?.contentHash);
    ctx.executor.fetchContent.mockResolvedValue(bytes('remote'));
    await expect(
      processDownload({ ...file, deleted, intent }, ctx)
    ).rejects.toThrow(SyncConflictError);
    const stored = await ctx.state.getFile(path);
    expect(stored).toMatchObject({ status: 'conflict', errorMessage: intent });
    expect(await ctx.savedSide(stored!.conflictId!, deleted ? 'local' : 'remote')).toBe(
      deleted ? 'local' : 'remote'
    );
    expect(Boolean(await ctx.fs.fileInfo(path))).toBe(deleted);
  }
);
