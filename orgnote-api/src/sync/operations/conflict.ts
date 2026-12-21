import type {
  RemoteFile,
  SyncContext,
  UploadResult,
  UploadSnapshot,
} from '../types';
import { MergeOutcome, isMergeableFile } from '../types';
import { mergeFile } from '../merge/file-merge';
import { generateConflictPath } from '../conflict-path';
import { hashContent } from '../utils/content-hash';
import { SyncConflictError, SyncReplanError, withSyncPathLock } from '../guard';
import { assertCurrent, checkLocal, readLocal, writeVerified } from './local';

export { generateConflictPath } from '../conflict-path';

export const hasConflict = (file: {
  conflictPath?: string;
  status?: string;
}): boolean => file.status === 'conflict' || Boolean(file.conflictPath);

export const preserveConflict = async (
  file: RemoteFile,
  remote: Uint8Array | undefined,
  ctx: SyncContext
): Promise<never> => {
  const { path, version, localHash } = file;
  const stored = await ctx.state.getFile(path);
  if (stored?.status === 'conflict') throw new SyncConflictError();
  const local = await checkLocal(path, localHash, ctx);
  const alternative = remote ?? local;
  if (!alternative) throw new SyncReplanError();
  const side = remote ? 'remote' : 'local';
  const conflictPath = generateConflictPath(
    path,
    `${ctx.deviceName ?? 'device'}-${side}`
  );
  await writeVerified(conflictPath, alternative, ctx);
  assertCurrent(ctx);
  await ctx.state.setFile(path, {
    mtime: 0,
    size: 0,
    ...stored,
    status: 'conflict',
    conflictPath,
    conflictVersion: version || undefined,
    errorMessage: file.intent ?? 'edit-edit',
  });
  throw new SyncConflictError();
};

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
  const stored = await ctx.state.getFile(path);
  const base = await ctx.baseStore?.get(path);
  if (
    !base ||
    !stored?.version ||
    base.version !== stored.version ||
    base.path !== path
  )
    return;
  if (
    !isMergeableFile(path, base.content.length) ||
    base.contentHash !== stored.contentHash
  )
    return;
  if ((await hashContent(base.content)) !== base.contentHash) return;
  const result = mergeFile(path, { base: base.content, local, remote });
  if (result.outcome === MergeOutcome.Merged) return result.mergedContent;
};
