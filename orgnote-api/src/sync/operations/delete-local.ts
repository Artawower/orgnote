import { checkMoveDestination } from '../move';
import type { PlannedDeletion, SyncedFile, SyncContext } from '../types';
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
    ...(ctx.resolvedConflictId && {resolvedConflictId:ctx.resolvedConflictId}),
    syncedAt: ctx.serverTime,
  });
  await ctx.baseStore?.remove(path);
};

const canApplyDeletion = (
  file: PlannedDeletion,
  stored: SyncedFile | null
): boolean => {
  if (!stored || stored.status === 'conflict') return false;
  if (!(file.version > (stored.version ?? 0))) return false;
  if (!file.localHash) return true;
  const approved = !stored.deletionHeld || file.reviewed === true;
  return approved && file.localHash === stored.contentHash;
};

export const processDeleteLocal = async (
  file: PlannedDeletion,
  ctx: SyncContext
): Promise<void> =>
  withSyncPathLock(file.path, async () => {
    const { path, version, localHash } = file;
    const stored = await ctx.state.getFile(path);
    if (!canApplyDeletion(file, stored)) throw new SyncReplanError();
    if (localHash) {
      await checkMoveDestination(file, stored, ctx);
      await archiveLocal(path, localHash, ctx);
    }
    await checkLocal(path, undefined, ctx);
    await confirmDeletion(path, version, ctx);
  });
