import { runWithConcurrency } from '../utils/run-with-concurrency';
import type { CreateSyncPlanParams, SyncPlan, SyncStateData } from './types';
import { createSyncPathIgnore, scanSyncTree, findDeletedLocally } from './scan';
import { fetchRemoteChanges } from './fetch';
import { createPlan } from './plan';
import { getOldestSyncedAt } from './utils/oldest-synced-at';
import { hashContent } from './utils/content-hash';

const HASH_CONCURRENCY = 4;
const BULK_DELETE_COUNT = 10;

const scan = async ({ fs, rootPath, ignorePatterns }: CreateSyncPlanParams) => {
  const { files, blocked, directories } = await scanSyncTree(
    fs,
    rootPath,
    ignorePatterns
  );
  const localFiles = await runWithConcurrency(
    files,
    HASH_CONCURRENCY,
    async (file) => {
      const content = await fs.readFile(file.path, 'binary');
      if (!(content instanceof Uint8Array))
        throw new Error('Invalid binary sync read');
      return { ...file, contentHash: await hashContent(content) };
    }
  );
  return { localFiles, blocked, directories };
};

const guardDeletions = (
  plan: SyncPlan,
  empty: boolean,
  state: SyncStateData
): void => {
  const destructive = [
    ...plan.toDeleteRemote,
    ...plan.toDeleteLocal.filter((file) => file.localHash),
  ];
  const holdAll = empty || destructive.length >= BULK_DELETE_COUNT;
  const held = destructive.filter(
    ({ path }) => holdAll || state.files[path]?.deletionHeld
  );
  if (!held.length) return;
  plan.heldDeletions = held;
  const blocked = new Set(held.map((file) => file.path));
  plan.blocked = [...(plan.blocked ?? []), ...blocked];
  plan.toDeleteRemote = plan.toDeleteRemote.filter(
    (file) => !blocked.has(file.path)
  );
  plan.toDeleteLocal = plan.toDeleteLocal.filter(
    (file) => !blocked.has(file.path)
  );
};

export async function createSyncPlan(
  params: CreateSyncPlanParams
): Promise<SyncPlan> {
  const { api, state, ignorePatterns } = params;
  const stateData = await state.get();
  const ignore = createSyncPathIgnore(ignorePatterns);
  const { localFiles, blocked, directories } = await scan(params);
  const deletedLocally = findDeletedLocally(localFiles, stateData, ignore);
  const interrupted = Object.entries(stateData.files).some(
    ([path, file]) =>
      file.attemptedHash && file.status !== 'conflict' && !ignore(path)
  );
  const since = interrupted ? undefined : getOldestSyncedAt(stateData, ignore);
  const { files, serverTime } = await fetchRemoteChanges(api, since);
  const remoteFiles = files.filter((file) => !ignore(file.path));
  const plan = createPlan({
    localFiles,
    deletedLocally,
    remoteFiles,
    stateData,
    serverTime,
    blocked,
    directories,
  });
  guardDeletions(plan, !localFiles.length, stateData);
  return plan;
}
