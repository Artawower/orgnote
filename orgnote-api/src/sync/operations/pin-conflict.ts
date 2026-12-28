import type { ConflictManifest, ConflictRecord } from '../conflict-store';
import {
  conflictId,
  conflictState,
  ConflictStorageError,
} from '../conflict-store';
import { SyncConflictError, SyncReplanError } from '../guard';
import type { RemoteFile, SyncContext, SyncedFile } from '../types';
import { hashContent } from '../utils/content-hash';
import { assertCurrent, checkLocal, stableMtime } from './local';
import { confirm, snapshot } from './snapshot';

const baseReference = (stored: SyncedFile | null, generation?: string) =>
  stored?.version && stored.baseGeneration === generation
    ? {
        version: stored.version,
        hash: stored.contentHash,
        deleted: stored.deleted,
      }
    : undefined;

export const makeRecord = async (
  file: RemoteFile,
  sides: Pick<ConflictRecord, 'local' | 'remote'>,
  scope: Pick<ConflictManifest, 'binding' | 'generation' | 'base'>
): Promise<ConflictRecord> => {
  const { local, remote } = sides;
  if ((!local && !remote) || file.intent === 'recover')
    throw new SyncReplanError();
  const data: Omit<ConflictManifest, 'id'> = {
    ...scope,
    path: file.path,
    reason: file.intent ?? 'edit-edit',
    remoteVersion: file.version || undefined,
    local: local ? { hash: await hashContent(local) } : 'deleted',
    remote: remote
      ? { hash: await hashContent(remote) }
      : file.intent === 'unknown-lineage'
        ? 'unknown'
        : 'deleted',
    status: 'open',
  };
  return { ...sides, manifest: { ...data, id: await conflictId(data) } };
};

const sameBytes = async (local: Uint8Array, remote?: Uint8Array) =>
  remote !== undefined &&
  (await hashContent(local)) === (await hashContent(remote));

const settleMatchingSides = async (
  file: RemoteFile,
  local: Uint8Array,
  ctx: SyncContext
) => {
  const settled = await snapshot(file.path, local);
  settled.mtime = await stableMtime(file.path, settled.contentHash, ctx);
  await confirm(settled, file.version, ctx);
};

export const preserveConflict = async (
  file: RemoteFile,
  remote: Uint8Array | undefined,
  ctx: SyncContext
): Promise<void> => {
  const { path, localHash } = file;
  const { state, conflicts } = ctx;
  if (!conflicts) throw new ConflictStorageError();
  const stored = await state.getFile(path);
  if (stored?.status === 'conflict') throw new SyncConflictError();
  const local = await checkLocal(path, localHash, ctx);
  if (file.version > 0 && local && (await sameBytes(local, remote)))
    return settleMatchingSides(file, local, ctx);
  const { generation } = await state.get();
  const record = await makeRecord(
    file,
    { local, remote },
    {
      binding: conflicts.binding,
      generation,
      base: baseReference(stored, generation),
    }
  );
  assertCurrent(ctx);
  await conflicts.pin(record);
  assertCurrent(ctx);
  await state.setFile(path, conflictState(record.manifest, stored));
  throw new SyncConflictError();
};
