import type { SyncStateData } from '../types';

type ShouldIgnorePath = (path: string) => boolean;
interface EarliestSync {
  time?: string;
  timestamp: number;
}

export const getOldestSyncedAt = (
  stateData: SyncStateData,
  shouldIgnorePath: ShouldIgnorePath = () => false
): string | undefined =>
  Object.entries(stateData.files).reduce<EarliestSync | undefined>(
    (oldest, [path, { syncedAt }]) => {
      if (!oldest || (syncedAt && syncedAt === oldest.time)) return oldest;
      const timestamp = syncedAt ? Date.parse(syncedAt) : NaN;
      if (timestamp >= oldest.timestamp || shouldIgnorePath(path)) return oldest;
      if (!Number.isFinite(timestamp)) return undefined;
      return { time: syncedAt, timestamp };
    },
    { timestamp: Infinity }
  )?.time;
