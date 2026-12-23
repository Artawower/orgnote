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
      if (data.generation && data.generation !== generation)
        throw new Error('Sync generation changed. Review required.');
      if (generation) data.generation = generation;
    },

    async saveReplay(replay, generation) {
      if (data.generation !== generation)
        throw new Error('Sync generation changed. Review required.');
      data.replay = replay;
    },

    async setCheckpoint(checkpoint, generation) {
      if (data.generation && generation !== data.generation)
        throw new Error('Sync generation changed. Review required.');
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
