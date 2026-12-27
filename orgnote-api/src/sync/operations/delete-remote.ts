import { checkMoveDestination } from '../move';
import { SyncProtocolError } from '../protocol-error';
import type { PlannedDeletion, SyncContext } from '../types';
import { SyncReplanError } from '../guard';
import { checkLocal } from './local';
import { confirmDeletion } from './delete-local';

export const processDeleteRemote = async (
  file: PlannedDeletion,
  ctx: SyncContext
): Promise<void> => {
  const { path, version } = file;
  const stored = await ctx.state.getFile(path);
  if (
    !Number.isSafeInteger(version) ||
    version <= 0 ||
    stored?.version !== version ||
    stored.status !== 'synced' ||
    stored.deleted ||
    (stored.deletionHeld && !file.reviewed) ||
    stored.attemptedHash
  )
    throw new SyncReplanError();
  await checkMoveDestination(file, stored, ctx);
  await checkLocal(path, undefined, ctx);
  const result = await ctx.executor.deleteRemote(path, version);
  if (result.status === 'conflict') throw new SyncReplanError();
  if (!Number.isSafeInteger(result.version) || result.version !== version + 1)
    throw new SyncProtocolError('deletionAck');
  await confirmDeletion(path, result.version, ctx);
  await checkLocal(path, undefined, ctx);
};
