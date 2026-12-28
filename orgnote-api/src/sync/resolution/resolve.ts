import { SyncReplanError, withSyncPathLock } from '../guard';
import { canMerge } from '../merge/file-merge';
import { confirmDeletion } from '../operations/delete-local';
import {
  archiveLocal,
  assertCurrent,
  checkLocal,
  replaceLocal,
  stableMtime,
} from '../operations/local';
import { confirm, snapshot } from '../operations/snapshot';
import type { UploadSnapshot } from '../types';
import { inspectConflict, type ConflictReview } from './review';
import { publishResolution, type ReviewContext } from './remote';

export interface ConflictResolution {
  id: string;
  token: string;
  choice: 'local' | 'remote' | 'both' | 'manual';
  draft?: Uint8Array;
}

const selected = (review: ConflictReview, request: ConflictResolution) => {
  const { choice, draft } = request;
  if (!request.token || review.token !== request.token || review.offline)
    throw new SyncReplanError();
  if (review.decided && choice !== 'remote') throw new SyncReplanError();
  if (
    choice === 'manual' &&
    review.text &&
    draft &&
    canMerge(review.path, draft)
  )
    return draft;
  if (choice === 'both' && review.both) return review.both;
  if (choice === 'local' || choice === 'remote') return review[choice];
  throw new SyncReplanError();
};

const commit = async (
  ctx: ReviewContext,
  review: ConflictReview,
  file?: UploadSnapshot
) => {
  const { path, workingHash, version, remoteHash } = review;
  await checkLocal(path, workingHash, ctx);
  if (review.decided) return version;
  if (review.generation) return publishResolution(ctx, review, file);
  if ((file?.contentHash ?? '') === remoteHash) return version;
  const ack = file
    ? await ctx.executor.upload(file, version)
    : await ctx.executor.deleteRemote(path, version);
  if (ack.status !== 'ok' || ack.version !== version + 1)
    throw new SyncReplanError();
  return ack.version;
};

const apply = async (
  ctx: ReviewContext,
  review: ConflictReview,
  content?: Uint8Array
) => {
  const { path, workingHash, id } = review;
  const file = content && (await snapshot(path, content));
  const version = await commit(ctx, review, file);
  await checkLocal(path, workingHash, ctx);
  if (file) {
    await replaceLocal({ path, localHash: workingHash }, file.content, ctx);
    file.mtime = await stableMtime(path, file.contentHash, ctx);
    await confirm(file, version, ctx);
  } else {
    if (workingHash) await archiveLocal(path, workingHash, ctx);
    await checkLocal(path, undefined, ctx);
    if (version) await confirmDeletion(path, version, ctx);
    else {
      await ctx.state.removeFile(path);
      await ctx.baseStore?.remove(path);
    }
  }
  assertCurrent(ctx);
  ctx.persist?.();
  await ctx.conflicts.close(id);
};

export const resolveConflict = async (
  ctx: ReviewContext,
  input: ConflictResolution
) => {
  const request = {
    ...input,
    draft: input.draft && new Uint8Array(input.draft),
  };
  const { manifest } = await ctx.conflicts.read(request.id);
  return withSyncPathLock(manifest.path, async () => {
    const review = await inspectConflict(ctx, request.id, false);
    const content = selected(review, request);
    if (review.replica && (review.workingHash ?? '') !== review.remoteHash)
      throw new SyncReplanError();
    await apply({ ...ctx, resolvedConflictId: request.id }, review, content);
  });
};
