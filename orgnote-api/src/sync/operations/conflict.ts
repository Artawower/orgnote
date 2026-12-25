import { verifiedMergeBase } from './merge-base';
import type { SyncContext, UploadResult, UploadSnapshot } from '../types';
import { MergeOutcome, isMergeableFile } from '../types';
import { mergeFile } from '../merge/file-merge';
import { preserveConflict } from './pin-conflict';
import { hashContent } from '../utils/content-hash';
import { SyncReplanError, withSyncPathLock } from '../guard';
import { readLocal } from './local';

export { generateConflictPath } from '../conflict-path';

export const hasConflict = (file: {
  conflictPath?: string;
  status?: string;
}): boolean => file.status === 'conflict' || Boolean(file.conflictPath);

export { preserveConflict };

export const handleConflict = async (
  path: string,
  result: Extract<UploadResult, { status: 'conflict' }>,
  ctx: SyncContext
): Promise<void> => {
  const local = await readLocal(path, ctx);
  if (!local || !result.serverVersion) throw new SyncReplanError();
  const file = {
    path,
    version: result.serverVersion,
    deleted: false,
    updatedAt: '',
    localHash: await hashContent(local),
  };
  if (result.deleted) {
    return withSyncPathLock(path, () =>
      preserveConflict(
        { ...file, deleted: true, intent: 'edit-delete' },
        undefined,
        ctx
      )
    );
  }
  const remote = await ctx.executor.fetchContent(file);
  return withSyncPathLock(path, () => preserveConflict(file, remote, ctx));
};

export const tryMergeConflict = async (
  file: UploadSnapshot,
  remote: Uint8Array,
  ctx: SyncContext
): Promise<Uint8Array | undefined> => {
  const { path, content: local } = file;
  if (!isMergeableFile(path, Math.max(local.length, remote.length))) return;
  const base = await verifiedMergeBase(path, ctx);
  if (!base) return;
  const result = mergeFile(path, { base, local, remote });
  if (result.outcome === MergeOutcome.Merged) return result.mergedContent;
};
