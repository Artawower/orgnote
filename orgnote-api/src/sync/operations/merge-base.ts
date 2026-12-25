import type { SyncContext } from '../types';
import { isMergeableFile } from '../types';
import { hashContent } from '../utils/content-hash';
import { assertCurrent } from './local';

export const verifiedMergeBase = async (path: string, ctx: SyncContext) => {
  const stored = await ctx.state.getFile(path);
  if (!stored?.version || stored.deleted || !stored.contentHash) return;
  const { version, contentHash, baseGeneration } = stored;
  const { generation } = await ctx.state.get();
  if (baseGeneration && baseGeneration !== generation) return;
  if (!isMergeableFile(path, stored.size)) return;
  const cached = await ctx.baseStore?.get(path);
  if (
    cached &&
    (cached.path !== path ||
      cached.version !== version ||
      cached.contentHash !== contentHash)
  )
    return;
  assertCurrent(ctx);
  let content = cached?.content;
  if (!content && generation && baseGeneration === generation) {
    const query = { path, version, contentHash, generation };
    content = await ctx.executor.fetchRevision?.(query);
  }
  if (!content || !isMergeableFile(path, content.length)) return;
  if ((await hashContent(content)) !== contentHash) return;
  return content;
};
