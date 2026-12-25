import { requireSyncGeneration } from './position';
import { withDeletionHolds } from './recovery';
import type { SyncState, SyncStateData } from './types';

export function createMemorySyncState(
  initial?: Partial<SyncStateData>
): SyncState & { pinGeneration(generation?: string): void } {
  const data: SyncStateData = {
    ...initial,
    files: { ...initial?.files },
  };

  return {
    async get() {
      return { ...data, files: { ...data.files } };
    },

    async getFile(path) {
      return data.files[path] ?? null;
    },

    async setFile(path, file) {
      data.files[path] = { ...file };
    },

    async holdDeletions(paths) {
      data.files = withDeletionHolds(data.files, paths);
    },

    pinGeneration(generation) {
      if (data.generation) requireSyncGeneration(data, generation);
      if (generation) data.generation = generation;
    },

    async saveReplay(replay, generation) {
      requireSyncGeneration(data, generation);
      data.replay = replay;
    },

    async setCheckpoint(checkpoint, generation) {
      if (data.generation) requireSyncGeneration(data, generation);
      delete data.replay;
      Object.assign(data, { checkpoint, generation });
    },

    async setSyncedAt(paths, syncedAt) {
      paths.forEach((path) => {
        const file = data.files[path];
        if (file) data.files[path] = { ...file, syncedAt };
      });
    },

    async removeFile(path) {
      delete data.files[path];
    },

    async clear() {
      data.files = {};
      delete data.replay;
      delete data.checkpoint;
      delete data.generation;
    },
  };
}
