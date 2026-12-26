import { getSyncCheckpoint } from './position';
import { SyncReviewRequiredError } from './review-required-error';
import { runWithConcurrency } from '../utils/run-with-concurrency';
import type {
  CreateSyncPlanParams,
  LocalFile,
  SyncPlan,
  SyncStateData,
} from './types';
import { verifiedHash } from './verified-hash';
import { createSyncPathIgnore, scanSyncTree, findDeletedLocally } from './scan';
import { fetchRemoteChanges } from './fetch';
import { replayFiles } from './replay';
import { createPlan } from './plan';
import { getOldestSyncedAt } from './utils/oldest-synced-at';
import { hashContent } from './utils/content-hash';

const HASH_CONCURRENCY = 4;
const BULK_DELETE_COUNT = 10;

const readHash = async (fs: CreateSyncPlanParams['fs'], file: LocalFile) => {
  const content = await fs.readFile(file.path, 'binary');
  if (!(content instanceof Uint8Array))
    throw new Error('Invalid binary sync read');
  return hashContent(content);
};

const scan = async (params: CreateSyncPlanParams, state: SyncStateData) => {
  const { fs, rootPath, ignorePatterns, reuseVerifiedHashes } = params;
  const { files, blocked, directories } = await scanSyncTree(
    fs,
    rootPath,
    ignorePatterns
  );
  const now = Date.now();
  const localFiles = await runWithConcurrency(
    files,
    HASH_CONCURRENCY,
    async (file) => {
      const known =
        reuseVerifiedHashes && verifiedHash(file, state.files[file.path], now);
      return { ...file, contentHash: known || (await readHash(fs, file)) };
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

const feedOptions = (
  state: SyncStateData,
  ignore: (path: string) => boolean
) => {
  const full =
    !state.replay &&
    Object.entries(state.files).some(
      ([path, file]) =>
        file.attemptedHash && file.status !== 'conflict' && !ignore(path)
    );
  const { generation } = state;
  const legacySince =
    full || generation ? undefined : getOldestSyncedAt(state, ignore);
  return {
    checkpoint: getSyncCheckpoint(state),
    generation,
    full,
    legacySince,
  };
};

export async function createSyncPlan(
  params: CreateSyncPlanParams
): Promise<SyncPlan> {
  const { api, state, ignorePatterns } = params;
  const stateData = await state.get();
  const ignore = createSyncPathIgnore(ignorePatterns);
  const { localFiles, blocked, directories } = await scan(params, stateData);
  const deletedLocally = findDeletedLocally(localFiles, stateData, ignore);
  const {
    files,
    conflicts,
    serverTime,
    checkpoint,
    generation,
    reviewRequired,
  } = await fetchRemoteChanges(api, feedOptions(stateData, ignore));
  if (
    reviewRequired &&
    !stateData.generation &&
    (localFiles.length || deletedLocally.length || blocked.size)
  )
    throw new SyncReviewRequiredError('reset');
  const remoteFiles = replayFiles(stateData, files).filter(
    (file) => !ignore(file.path)
  );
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
  return generation
    ? {
        ...plan,
        checkpoint,
        generation,
        received: remoteFiles,
        ...(conflicts && {
          conflicts: conflicts.filter((ref) => !ignore(ref.path)),
        }),
      }
    : plan;
}
