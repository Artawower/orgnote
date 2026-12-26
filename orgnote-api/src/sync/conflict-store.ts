import { to } from '../utils/to-error';
import { textToUint8Array } from '../utils/binary';
import { hashContent } from './utils/content-hash';
import type { SyncedFile, SyncState } from './types';

export type ConflictSide = 'local' | 'remote';
export type ConflictSnapshot = { hash: string } | 'deleted' | 'unknown';

export interface ConflictManifest {
  id: string;
  binding: string;
  replica?: true;
  path: string;
  generation?: string;
  reason: 'edit-edit' | 'edit-delete' | 'delete-edit' | 'unknown-lineage';
  base?: { version: number; hash?: string; deleted?: boolean };
  remoteVersion?: number;
  local: ConflictSnapshot;
  remote: ConflictSnapshot;
  status: 'open' | 'resolved';
  resolvedAt?: number;
}

export interface ConflictRecord {
  manifest: ConflictManifest;
  local?: Uint8Array;
  remote?: Uint8Array;
}

export interface ConflictStore {
  binding: string;
  list(indexed?: ReadonlySet<string>): Promise<ConflictManifest[]>;
  read(id: string): Promise<ConflictRecord>;
  close(id: string): Promise<void>;
  pin(record: ConflictRecord): Promise<void>;
}

const retentionDays = 30;
const dayMs = 86_400_000;
export const expiredConflict = (m: ConflictManifest) =>
  m.status === 'resolved' &&
  !!m.resolvedAt &&
  m.resolvedAt < Date.now() - retentionDays * dayMs;

export class ConflictStorageError extends Error {
  constructor() {
    super(
      'Sync conflict snapshots unavailable or invalid. Review recovery storage.'
    );
    this.name = 'ConflictStorageError';
  }
}

const fingerprint = (side: ConflictSnapshot) =>
  typeof side === 'string' ? side : side.hash;

export const conflictId = (m: Omit<ConflictManifest, 'id'>) =>
  hashContent(
    textToUint8Array(
      JSON.stringify([
        m.path,
        m.generation,
        m.reason,
        m.base?.version,
        m.base?.hash,
        m.base?.deleted,
        m.remoteVersion,
        fingerprint(m.local),
        fingerprint(m.remote),
      ])
    )
  );

export const verifyConflict = async (
  record: ConflictRecord,
  binding: string,
  id: string
): Promise<ConflictRecord> => {
  const { manifest } = record;
  if (
    manifest.binding !== binding ||
    manifest.id !== id ||
    (await conflictId(manifest)) !== id
  )
    throw new ConflictStorageError();
  for (const side of ['local', 'remote'] as const) {
    const ref = manifest[side];
    const bytes = record[side];
    if (
      typeof ref === 'string'
        ? bytes
        : !bytes || (await hashContent(bytes)) !== ref.hash
    )
      throw new ConflictStorageError();
  }
  return record;
};

export const conflictState = (
  manifest: ConflictManifest,
  stored?: SyncedFile | null
): SyncedFile => ({
  mtime: 0,
  size: 0,
  ...stored,
  status: 'conflict',
  conflictId: manifest.id,
  conflictVersion: manifest.remoteVersion,
  errorMessage: manifest.reason,
});

export const recoverConflicts = async (
  state: SyncState,
  store: ConflictStore
) => {
  const { files } = await state.get();
  const indexed = new Set<string>();
  for (const file of Object.values(files)) {
    if (file.status === 'conflict' && file.conflictId)
      indexed.add(file.conflictId);
  }
  for (const manifest of await store.list(indexed)) {
    const { path, status, binding, id } = manifest;
    if (binding !== store.binding) throw new ConflictStorageError();
    if (
      files[path]?.resolvedConflictId === id &&
      files[path]?.status === 'synced' &&
      status === 'open'
    ) {
      await store.close(id);
      continue;
    }
    if (manifest.replica) continue;
    if (status !== 'open' || files[path]?.status === 'conflict') continue;
    if ((await conflictId(manifest)) !== id) throw new ConflictStorageError();
    const snapshot = await to(store.read)(id);
    const next = conflictState(manifest, files[path]);
    if (snapshot.isErr()) next.errorMessage = 'snapshot-damaged';
    await state.setFile(path, next);
  }
};
