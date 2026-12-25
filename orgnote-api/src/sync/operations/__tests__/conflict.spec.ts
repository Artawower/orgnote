import { expect, test } from 'vitest';
import { SyncConflictError, SyncReplanError } from '../../guard';
import { handleConflict, hasConflict } from '../conflict';
import {
  bytes,
  configPath,
  conflict,
  createContext,
  notFound,
  path,
} from './fixtures';

test.each([path, configPath])(
  'handleConflict keeps the working file and saves the other revision for %s',
  async (name) => {
    const ctx = createContext();
    const previous = await ctx.track('base', name);
    await ctx.save('local', 1, name);
    ctx.executor.fetchContent.mockResolvedValue(bytes('remote'));
    await expect(handleConflict(name, conflict, ctx)).rejects.toThrow(
      SyncConflictError
    );
    const stored = await ctx.state.getFile(name);
    expect(stored).toMatchObject({
      ...previous,
      status: 'conflict',
      conflictVersion: 2,
    });
    expect(hasConflict(stored!)).toBe(true);
    expect(await ctx.savedSide(stored!.conflictId!, 'remote')).toBe('remote');
    expect(await ctx.fs.readFile(name)).toBe('local');
  }
);

test('handleConflict never treats a 404 as permission to delete', async () => {
  const ctx = createContext();
  const previous = await ctx.track();
  await ctx.save('local');
  const error = notFound();
  ctx.executor.fetchContent.mockRejectedValue(error);
  await expect(handleConflict(path, conflict, ctx)).rejects.toBe(error);
  expect(await ctx.fs.readFile(path)).toBe('local');
  expect(await ctx.state.getFile(path)).toEqual(previous);
});

test('handleConflict defers if the local file disappears or the remote revision is unknown', async () => {
  const ctx = createContext();
  await expect(handleConflict(path, conflict, ctx)).rejects.toThrow(
    SyncReplanError
  );
  await ctx.save('local');
  await expect(
    handleConflict(path, { ...conflict, serverVersion: 0 }, ctx)
  ).rejects.toThrow(SyncReplanError);
  expect(ctx.executor.fetchContent).not.toHaveBeenCalled();
});
