import type { SyncState, SyncStateData, SyncedFile } from 'orgnote-api';
import { requireSyncGeneration, withDeletionHolds } from 'orgnote-api';
import { initStore } from '../store/store.js';
import { getLogger } from '../logger.js';

const logger = getLogger();

type PersistentSyncState = SyncState & {
  pinGeneration: (generation?: string) => void;
  verifiedAt: () => number | undefined;
  markVerified: (at: number) => void;
};

export const createSyncState = (
  accountName: string,
  ignorePatterns: readonly string[] = []
): PersistentSyncState => {
  const scope = JSON.stringify(ignorePatterns);
  const onRecovery = (): void => {
    logger.warn(
      'Corrupted sync state was quarantined; rebuilding state with a full sync'
    );
  };
  const { get, set, clear } = initStore(accountName, onRecovery);

  const position = () => {
    const feed = get('feed');
    if (!feed) return;
    const { generation, checkpoint, replay } = feed;
    return feed.scope === scope ? { generation, checkpoint, replay } : { generation };
  };

  const getData = (): SyncStateData => {
    return { ...position(), files: get('files') ?? {} };
  };

  const saveData = (data: SyncStateData): void => {
    set('files', data.files);
  };

  return {
    get: async () => getData(),

    verifiedAt: () => {
      const at: unknown = get('verifiedAt');
      return typeof at === 'number' ? at : undefined;
    },

    markVerified: (at) => set('verifiedAt', at),

    pinGeneration: (generation) => {
      const feed = get('feed');
      if (feed) requireSyncGeneration(feed, generation);
      if (!feed && generation) set('feed', { generation });
    },

    saveReplay: async (replay, generation) => {
      const feed = requireSyncGeneration(position(), generation);
      set('feed', { ...feed, generation, scope, replay });
    },

    setCheckpoint: async (checkpoint, generation) => {
      requireSyncGeneration(get('feed'), generation);
      set('feed', { generation, scope, checkpoint });
    },

    getFile: async (path: string) => {
      const data = getData();
      return data.files[path] ?? null;
    },

    setFile: async (path: string, file: SyncedFile) => {
      const data = getData();
      data.files[path] = file;
      saveData(data);
    },

    holdDeletions: async (paths) => {
      saveData({ files: withDeletionHolds(getData().files, paths) });
    },

    setSyncedAt: async (paths: readonly string[], syncedAt: string) => {
      const data = getData();
      paths.forEach((path) => {
        const file = data.files[path];
        if (file) data.files[path] = { ...file, syncedAt };
      });
      saveData(data);
    },

    removeFile: async (path: string) => {
      const data = getData();
      delete data.files[path];
      saveData(data);
    },

    clear: async () => clear(),
  };
};
