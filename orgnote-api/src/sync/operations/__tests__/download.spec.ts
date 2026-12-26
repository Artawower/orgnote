import { expect, test, vi } from 'vitest';
import { uint8ArrayToText } from '../../../utils/binary';
import { SyncConflictError, SyncReplanError } from '../../guard';
import { processDownload } from '../download';
import { verifiedHash } from '../../verified-hash';
import type { LocalFile } from '../../types';
import { bytes, createContext, hash, path, remoteFile } from './fixtures';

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

test('processDownload recovery of a lost reply never lets the next plan skip a newer edit', async () => {
  const ctx = createContext();
  const previous = await ctx.track('A');
  await ctx.state.setFile(path, { ...previous, attemptedHash: await hash('B') });
  const edited = await ctx.save('C');
  const remote = { ...(await remoteFile('B', edited.contentHash)), intent: 'recover' as const };
  ctx.executor.fetchContent.mockResolvedValue(bytes('B'));
  await expect(processDownload(remote, ctx)).rejects.toThrow(SyncReplanError);
  const stored = await ctx.state.getFile(path);
  expect(stored).toMatchObject({ contentHash: remote.contentHash, mtime: 0 });
  expect(await ctx.fs.readFile(path)).toBe('C');
  const later = edited.mtime + 60_000;
  expect(verifiedHash(edited, stored ?? undefined, later)).toBeUndefined();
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

test.each([0, 1, 2])(
  'processDownload never trusts its mtime when an edit lands at stat %i after the bytes are written',
  async (editAt) => {
    const ctx = createContext();
    await ctx.track('A');
    await ctx.save('A');
    ctx.executor.fetchContent.mockResolvedValue(bytes('B'));
    const readFile = vi.mocked(ctx.fs.readFile).getMockImplementation()!;
    const fileInfo = vi.mocked(ctx.fs.fileInfo).getMockImplementation()!;
    let statsAfterWrite: number | undefined;
    let edited: LocalFile | undefined;
    vi.mocked(ctx.fs.readFile).mockImplementation(async (name, encoding) => {
      const content = await readFile(name, encoding);
      const isB = uint8ArrayToText(content as Uint8Array) === 'B';
      if (name === path && isB && statsAfterWrite === undefined) statsAfterWrite = 0;
      return content;
    });
    vi.mocked(ctx.fs.fileInfo).mockImplementation(async (name) => {
      if (name === path && statsAfterWrite !== undefined && !edited)
        if (statsAfterWrite++ === editAt) edited = await ctx.save('C');
      return fileInfo(name);
    });
    await processDownload(await remoteFile('B', await hash('A')), ctx);
    const stored = (await ctx.state.getFile(path)) ?? undefined;
    expect(edited).toBeDefined();
    expect(verifiedHash(edited!, stored, edited!.mtime + 60_000)).toBeUndefined();
  }
);

test('processDownload records the mtime of a download nobody touched afterwards', async () => {
  const ctx = createContext();
  const remote = await remoteFile('B');
  ctx.executor.fetchContent.mockResolvedValue(bytes('B'));
  await processDownload(remote, ctx);
  const info = await ctx.fs.fileInfo(path);
  const stored = (await ctx.state.getFile(path)) ?? undefined;
  expect(stored?.mtime).toBe(info?.mtime);
  expect(info?.mtime).toBeGreaterThan(0);
  const later = await ctx.save('C');
  expect(verifiedHash(later, stored, later.mtime + 60_000)).toBeUndefined();
});
