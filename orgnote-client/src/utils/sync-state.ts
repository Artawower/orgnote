import { withDeletionHolds } from 'orgnote-api';
import type { SyncState, SyncStateData } from 'orgnote-api';

const setFilesSyncedAt = (
  files: SyncStateData['files'],
  paths: readonly string[],
  syncedAt: string,
): SyncStateData['files'] => {
  const updatedFiles = { ...files };
  paths.forEach((path) => {
    const file = updatedFiles[path];
    if (file) updatedFiles[path] = { ...file, syncedAt };
  });
  return updatedFiles;
};

export const createSyncState = (
  data: { value: SyncStateData | null },
  isCurrent: () => boolean = () => true,
): SyncState => {
  const save = (next: SyncStateData) => {
    if (!isCurrent()) throw new Error('Sync profile is no longer current');
    data.value = next;
  };
  const update = (files: SyncStateData['files']) => save({ ...data.value, files });
  return {
    get: async () => data.value ?? { files: {} },
    saveReplay: async (replay, generation) => {
      if (data.value?.generation !== generation) throw new Error('Sync generation changed. Review required.');
      save({ ...data.value, replay });
    },
    setCheckpoint: async (checkpoint, generation) => {
      if (data.value?.generation !== generation)
        throw new Error('Sync generation changed. Review required.');
      save({ ...data.value, checkpoint, generation, replay: undefined });
    },
    getFile: async (path) => data.value?.files[path] ?? null,
    setFile: async (path, file) => update({ ...data.value?.files, [path]: file }),
    holdDeletions: async (paths) => {
      if (data.value) update(withDeletionHolds(data.value.files, paths));
    },
    setSyncedAt: async (paths, syncedAt) => {
      if (data.value) update(setFilesSyncedAt(data.value.files, paths, syncedAt));
    },
    removeFile: async (path) => {
      if (!data.value) return;
      const files = { ...data.value.files };
      delete files[path];
      update(files);
    },
    clear: async () => save({ files: {} }),
  };
};
