import { ErrorFileNotFound } from '../../models/file-system';
import { to } from '../../utils/to-error';
import { SyncReplanError } from '../guard';
import type { SyncContext } from '../types';
import { hashContent } from '../utils/content-hash';
import { readBinaryContent } from './read-binary-content';

export const assertCurrent = (ctx: SyncContext): void => {
  if (ctx.isCurrent && !ctx.isCurrent()) throw new SyncReplanError();
};

export const assertWritable = async (
  path: string,
  ctx: SyncContext
): Promise<void> => {
  if (await ctx.isDirtyFile?.(path)) throw new SyncReplanError();
  assertCurrent(ctx);
};

export const readLocal = async (
  path: string,
  ctx: SyncContext
): Promise<Uint8Array | undefined> => {
  assertCurrent(ctx);
  const info = await ctx.fs.fileInfo(path);
  if (!info) return undefined;
  if (info.type === 'directory' || info.isBrokenLink)
    throw new SyncReplanError();
  const result = await to(readBinaryContent)(ctx.fs, path);
  if (result.isOk()) return result.value;
  const error = result.error;
  if (
    error instanceof ErrorFileNotFound ||
    ('code' in error && error.code === 'ENOENT')
  )
    return undefined;
  throw error;
};

export const checkLocal = async (
  path: string,
  expected: string | undefined,
  ctx: SyncContext
) => {
  const bytes = await readLocal(path, ctx);
  const hash = bytes && (await hashContent(bytes));
  if (hash !== expected) throw new SyncReplanError();
  await assertWritable(path, ctx);
  return bytes;
};

// Trust a written file's mtime only if no write landed around the read that verified it.
export const stableMtime = async (
  path: string,
  expected: string,
  ctx: SyncContext
): Promise<number> => {
  const before = await ctx.fs.fileInfo(path);
  const bytes = await readLocal(path, ctx);
  const after = await ctx.fs.fileInfo(path);
  const unchanged =
    before && after && before.mtime === after.mtime && before.size === after.size;
  if (!unchanged || !bytes) return 0;
  return (await hashContent(bytes)) === expected ? before.mtime : 0;
};

const artifact = (path: string, kind: string) =>
  `${path}.sync-${kind}-${crypto.randomUUID()}`;

export const writeVerified = async (
  path: string,
  bytes: Uint8Array,
  ctx: SyncContext
) => {
  await checkLocal(path, undefined, ctx);
  await ctx.fs.writeFile(path, bytes);
  await checkLocal(path, await hashContent(bytes), ctx);
};

export const replaceLocal = async (
  target: { path: string; localHash?: string },
  content: Uint8Array,
  ctx: SyncContext
): Promise<void> => {
  const { path, localHash } = target;
  const previous = await checkLocal(path, localHash, ctx);
  if (localHash === (await hashContent(content))) return;
  if (ctx.recoverableWrites) {
    await checkLocal(path, localHash, ctx);
    await ctx.fs.writeFile(path, content);
    await checkLocal(path, await hashContent(content), ctx);
    return;
  }
  const staged = artifact(path, 'stage');
  await writeVerified(staged, content, ctx);
  if (previous) await writeVerified(artifact(path, 'prior'), previous, ctx);
  await checkLocal(path, localHash, ctx);
  await ctx.fs.rename(staged, path);
  await checkLocal(path, await hashContent(content), ctx);
};

export const archiveLocal = async (
  path: string,
  hash: string,
  ctx: SyncContext
) => {
  if (ctx.recoverableWrites) {
    await checkLocal(path, hash, ctx);
    return ctx.fs.deleteFile(path);
  }
  const prior = artifact(path, 'prior');
  await checkLocal(prior, undefined, ctx);
  await checkLocal(path, hash, ctx);
  await ctx.fs.rename(path, prior);
  await checkLocal(prior, hash, ctx);
};
