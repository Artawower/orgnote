import type {
  LocalFile,
  RemoteFile,
  SyncContext,
  UploadResult,
  UploadSnapshot,
} from '../types';
import { SyncReplanError, withSyncPathLock } from '../guard';
import {
  assertCurrent,
  assertWritable,
  checkLocal,
  readLocal,
  replaceLocal,
} from './local';
import { preserveConflict, tryMergeConflict } from './conflict';
import { confirm, snapshot } from './snapshot';

const prepareUpload = async (
  file: LocalFile,
  ctx: SyncContext
): Promise<UploadSnapshot> => {
  const { path, expectedVersion = 0 } = file;
  const bytes = await readLocal(path, ctx);
  if (!bytes) throw new SyncReplanError();
  const sent = await snapshot(path, new Uint8Array(bytes), file.mtime);
  if (!file.contentHash || sent.contentHash !== file.contentHash)
    throw new SyncReplanError();
  const stored = await ctx.state.getFile(path);
  if (
    (stored?.version ?? 0) !== expectedVersion ||
    stored?.status === 'conflict'
  )
    throw new SyncReplanError();
  await assertWritable(path, ctx);
  await ctx.state.setFile(path, {
    mtime: 0,
    size: 0,
    status: 'pending',
    ...stored,
    attemptedHash: sent.contentHash,
  });
  assertCurrent(ctx);
  return sent;
};

export const processUpload = async (
  file: LocalFile,
  ctx: SyncContext
): Promise<void> => {
  const { path, expectedVersion = 0 } = file;
  const sent = await prepareUpload(file, ctx);
  const result = await ctx.executor.upload(sent, expectedVersion);
  if (result.status === 'conflict') {
    if (!Number.isSafeInteger(result.serverVersion) || result.serverVersion <= expectedVersion) {
      return withSyncPathLock(path, () => preserveConflict({
        path, localHash: sent.contentHash, intent: 'unknown-lineage',
        deleted: false, version: 0, updatedAt: '',
      }, undefined, ctx));
    }
    return reconcile(sent, result, ctx);
  }
  checkAcknowledgement(result.version, expectedVersion);
  await confirm(sent, result.version, ctx);
  await checkLocal(path, sent.contentHash, ctx);
};

const checkAcknowledgement = (version: number, expected: number) => {
  if (!Number.isSafeInteger(version) || version !== expected + 1)
    throw new Error('Invalid sync acknowledgement');
};

const reconcile = async (
  sent: UploadSnapshot,
  conflict: Extract<UploadResult, { status: 'conflict' }>,
  ctx: SyncContext
): Promise<void> => {
  const { serverVersion: version, deleted = false } = conflict;
  const { path, contentHash: localHash } = sent;
  const file = { path, version, deleted, updatedAt: '', localHash };
  if (deleted) {
    return withSyncPathLock(path, () =>
      preserveConflict({ ...file, intent: 'edit-delete' }, undefined, ctx)
    );
  }
  await checkLocal(path, localHash, ctx);
  const remote = await ctx.executor.fetchContent(file);
  const current = await snapshot(path, remote, sent.mtime);
  if (current.contentHash === localHash) {
    await confirm(sent, version, ctx);
    await checkLocal(path, localHash, ctx);
    return;
  }
  const merged = await tryMergeConflict(sent, remote, ctx);
  if (!merged)
    return withSyncPathLock(path, () => preserveConflict(file, remote, ctx));
  await retryMerge(file, merged, ctx);
};

const retryMerge = async (file: RemoteFile, merged: Uint8Array, ctx: SyncContext) => {
  const { path, version, localHash } = file;
  const retry = await snapshot(path, merged);
  await checkLocal(path, localHash, ctx);
  const result = await ctx.executor.upload(retry, version);
  if (result.status === 'conflict') throw new SyncReplanError();
  checkAcknowledgement(result.version, version);
  await withSyncPathLock(path, () => replaceLocal(file, merged, ctx));
  await confirm(retry, result.version, ctx);
};
