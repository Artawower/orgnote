import type { RemoteFile, SyncContext } from '../types';
import { SyncReplanError, withSyncPathLock } from '../guard';
import { assertCurrent, checkLocal, replaceLocal, stableMtime } from './local';
import { preserveConflict } from './conflict';
import { confirm, snapshot } from './snapshot';

export const processDownload = async (
  file: RemoteFile,
  ctx: SyncContext
): Promise<void> => {
  const { path, localHash, version, intent } = file;
  assertCurrent(ctx);
  const local = await checkLocal(path, localHash, ctx);
  if (file.deleted) {
    if (intent !== 'edit-delete') throw new SyncReplanError();
    return withSyncPathLock(path, () => preserveConflict(file, undefined, ctx));
  }
  const identical = local && localHash === file.contentHash?.toLowerCase();
  const bytes = identical ? local : await ctx.executor.fetchContent(file);
  const downloaded = await snapshot(path, bytes);
  if (
    file.contentHash &&
    downloaded.contentHash !== file.contentHash.toLowerCase()
  )
    throw new SyncReplanError();
  await withSyncPathLock(path, async () => {
    const stored = await ctx.state.getFile(path);
    if ((stored?.version ?? 0) > version || stored?.status === 'conflict')
      throw new SyncReplanError();
    if (intent === 'delete-edit') return preserveConflict(file, bytes, ctx);
    if (intent !== 'recover') await replaceLocal(file, bytes, ctx);
    // Recovery confirms remote bytes it did not write, so the next plan must reread the disk.
    downloaded.mtime =
      intent === 'recover'
        ? 0
        : await stableMtime(path, downloaded.contentHash, ctx);
    await confirm(downloaded, version, ctx);
    if (intent === 'recover') throw new SyncReplanError();
  });
};
