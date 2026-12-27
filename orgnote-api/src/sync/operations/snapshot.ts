import { SyncProtocolError } from '../protocol-error';
import type { SyncContext, UploadSnapshot } from '../types';
import { to } from '../../utils/to-error';
import { hashContent } from '../utils/content-hash';
import { assertCurrent } from './local';

export const snapshot = async (
  path: string,
  content: Uint8Array,
  mtime = 0
): Promise<UploadSnapshot> => ({
  path,
  content,
  mtime,
  size: content.length,
  contentHash: await hashContent(content),
});

export const confirm = async (
  file: UploadSnapshot,
  version: number,
  ctx: SyncContext
): Promise<void> => {
  if (!Number.isSafeInteger(version) || version <= 0)
    throw new SyncProtocolError('uploadAck');
  const { path, contentHash, content, mtime, size } = file;
  const { generation } = await ctx.state.get();
  assertCurrent(ctx);
  await ctx.state.setFile(path, {
    baseGeneration: generation,
    mtime,
    size,
    contentHash,
    version,
    status: 'synced',
    ...(ctx.resolvedConflictId && {resolvedConflictId:ctx.resolvedConflictId}),
    syncedAt: ctx.serverTime,
  });
  if (!ctx.baseStore) return;
  assertCurrent(ctx);
  const result = await to(ctx.baseStore.set)(path, {
    path,
    version,
    contentHash,
    content,
    updatedAt: ctx.serverTime,
  });
  if (result.isOk()) return;
  await ctx.baseStore.remove(path);
  throw result.error;
};
