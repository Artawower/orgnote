import type { PlannedDeletion, SyncContext } from '../types';
import { SyncReplanError, withSyncPathLock } from '../guard';
import { archiveLocal, assertCurrent, checkLocal } from './local';

export const confirmDeletion = async (
  path: string,
  version: number,
  ctx: SyncContext
) => {
  assertCurrent(ctx);
  await ctx.state.setFile(path, {
    mtime: 0,
    size: 0,
    version,
    deleted: true,
    status: 'synced',
    syncedAt: ctx.serverTime,
  });
  await ctx.baseStore?.remove(path);
};

export const processDeleteLocal = async (
  file: PlannedDeletion,
  ctx: SyncContext
): Promise<void> =>
  withSyncPathLock(file.path, async () => {
    const { path, version, localHash } = file;
    const stored = await ctx.state.getFile(path);
    if (
      !stored ||
      stored.status === 'conflict' ||
      !(version > (stored.version ?? 0))
    )
      throw new SyncReplanError();
    if (localHash && ((stored.deletionHeld && !file.reviewed) || localHash !== stored.contentHash))
      throw new SyncReplanError();
    if (localHash) await archiveLocal(path, localHash, ctx);
    await checkLocal(path, undefined, ctx);
    await confirmDeletion(path, version, ctx);
  });
