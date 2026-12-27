import { getSyncCheckpoint, hasConflict, SyncReviewRequiredError } from 'orgnote-api';
import type { BaseContentStore, FileSystemSession, SyncStateData } from 'orgnote-api';
import { hasWindow } from 'src/utils/platform-specific';
import { createSyncState } from 'src/utils/sync-state';
import { ORGNOTE_STORAGE_PREFIX, persistedStoreKey } from 'src/stores/persisted-store-key';

const SYNC_EPOCH_KEY = `${ORGNOTE_STORAGE_PREFIX}sync.epoch`;

export interface BoundSyncData extends SyncStateData {
  identity?: string;
  epoch?: string;
}

// Pinia persistence suppresses storage errors. A failed generation pin must stop writes.
export const persistSyncPosition = (stateData: BoundSyncData): void => {
  if (hasWindow()) window.localStorage.setItem(persistedStoreKey('sync'), JSON.stringify({ stateData }));
};

export const rotateSyncEpoch = (): string => {
  const epoch = crypto.randomUUID();
  if (hasWindow()) window.localStorage.setItem(SYNC_EPOCH_KEY, epoch);
  return epoch;
};

const readEpoch = (): string | undefined =>
  hasWindow() ? (window.localStorage.getItem(SYNC_EPOCH_KEY) ?? undefined) : undefined;

export const resetSyncData = (data: BoundSyncData | null, epoch: string): BoundSyncData => {
  const files = Object.entries(data?.files ?? {}).reduce<SyncStateData['files']>(
    (kept, [path, file]) => {
      if (hasConflict(file) && !file.conflictId) {
        kept[path] = { ...file, status: 'conflict', version: undefined, syncedAt: undefined };
      }
      return kept;
    },
    {},
  );
  return { epoch, files };
};

export interface SyncProfile {
  authGeneration: number;
  identity: string;
  session: FileSystemSession;
}

export const bindSyncPlan = (
  data: { value: BoundSyncData | null },
  profile: SyncProfile,
  currentProfile: () => SyncProfile | undefined,
) => {
  const { identity, session } = profile;
  if (data.value?.identity && data.value.identity !== identity)
    throw new SyncReviewRequiredError('profile');
  const epoch =
    data.value?.epoch && data.value.epoch === readEpoch() ? data.value.epoch : rotateSyncEpoch();
  if (data.value?.epoch !== epoch || !data.value.identity) {
    const generation = data.value?.identity ? data.value.generation : undefined;
    data.value = { ...resetSyncData(data.value, epoch), identity, generation };
  }
  const checkpoint = getSyncCheckpoint(data.value);

  const isCurrent = (): boolean => {
    const current = currentProfile();
    return (
      current?.identity === identity &&
      current.authGeneration === profile.authGeneration &&
      current.session.id === session.id &&
      data.value?.identity === identity &&
      data.value.epoch === epoch &&
      readEpoch() === epoch
    );
  };
  const state = createSyncState(data, isCurrent);
  return { planId: crypto.randomUUID(), epoch, fs: session.fs, state, isCurrent, checkpoint };
};

export const bindBaseStore = (
  store: BaseContentStore | null,
  epoch: string,
): BaseContentStore | undefined => {
  if (!store) return undefined;
  const key = (path: string): string => `${epoch}:${path}`;
  return {
    get: async (path) => {
      const entry = await store.get(key(path));
      return entry && { ...entry, path };
    },
    set: (path, entry) => store.set(key(path), entry),
    remove: (path) => store.remove(key(path)),
  };
};
