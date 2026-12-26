import type { SyncStateData } from '../types';

type ShouldIgnorePath = (path: string) => boolean;

export const getOldestSyncedAt = (
  stateData: SyncStateData,
  shouldIgnorePath: ShouldIgnorePath = () => false
): string | undefined => {
  let oldest: string | undefined;
  for (const [path, file] of Object.entries(stateData.files)) {
    const time = file.syncedAt;
    if (time && oldest && (time === oldest || Date.parse(time) >= Date.parse(oldest))) continue;
    if (shouldIgnorePath(path)) continue;
    if (!time || !Number.isFinite(Date.parse(time))) return undefined;
    oldest = time;
  }
  return oldest;
};
