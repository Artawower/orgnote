import { hasConflict } from 'orgnote-api';
import type { BaseContentStore, FileSystemSession, SyncStateData } from 'orgnote-api';
import { computed, type Ref } from 'vue';
import { hasWindow } from 'src/utils/platform-specific';
import { createSyncState } from 'src/utils/sync-state';

const epochKey = 'orgnote.sync.epoch';

export interface BoundSyncData extends SyncStateData {
  identity?: string;
  epoch?: string;
}

export const rotateSyncEpoch = (): string => {
  const epoch = crypto.randomUUID();
  if (hasWindow()) window.localStorage.setItem(epochKey, epoch);
  return epoch;
};

const readEpoch = (): string | undefined =>
  hasWindow() ? (window.localStorage.getItem(epochKey) ?? undefined) : undefined;

export const resetSyncData = (data: BoundSyncData | null, epoch: string): BoundSyncData => {
  const files: SyncStateData['files'] = {};
  for (const [path, file] of Object.entries(data?.files ?? {})) {
    if (!hasConflict(file)) continue;
    files[path] = { ...file, status: 'conflict', version: undefined, syncedAt: undefined };
  }
  return { epoch, files };
};

export interface SyncProfile {
  authGeneration: number;
  identity: string;
  session: FileSystemSession;
}

export const bindSyncPlan = (
  data: Ref<BoundSyncData | null>,
  profile: SyncProfile,
  currentProfile: () => SyncProfile | undefined,
) => {
  const epoch =
    data.value?.epoch && data.value.epoch === readEpoch() ? data.value.epoch : rotateSyncEpoch();
  const { identity, session } = profile;
  if (data.value?.epoch !== epoch || !data.value.identity) {
    data.value = { ...resetSyncData(data.value, epoch), identity };
  }
  if (data.value.identity !== identity)
    throw new Error('Sync profile changed. Review and reset the local sync cache.');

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
  const state = createSyncState(
    computed({
      get: () => data.value,
      set: (value) => {
        if (!isCurrent()) throw new Error('Sync profile is no longer current');
        data.value = value;
      },
    }),
  );
  return { planId: crypto.randomUUID(), epoch, fs: session.fs, state, isCurrent };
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
