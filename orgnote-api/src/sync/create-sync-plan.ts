import { holdUncertainMoves } from './move';
import { SyncScanError } from './scan-error';
import { getSyncCheckpoint } from './position';
import { SyncReviewRequiredError } from './review-required-error';
import { runWithConcurrency } from '../utils/run-with-concurrency';
import type {
  CreateSyncPlanParams,
  LocalFile,
  RemoteFile,
  SyncPlan,
  SyncStateData,
} from './types';
import { verifiedHash } from './verified-hash';
import { createSyncPathIgnore, scanSyncTree, findDeletedLocally } from './scan';
import { fetchRemoteChanges } from './fetch';
import { replayFiles } from './replay';
import { confirmedLive, createPlan } from './plan';
import { getOldestSyncedAt } from './utils/oldest-synced-at';
import { hashContent } from './utils/content-hash';

const HASH_CONCURRENCY = 4;
const BULK_DELETE_COUNT = 10;

const readHash = async (fs: CreateSyncPlanParams['fs'], file: LocalFile) => {
  const content = await fs.readFile(file.path, 'binary');
  if (!(content instanceof Uint8Array)) throw new SyncScanError('binaryRead');
  return hashContent(content);
};

const hashFiles = (
  params: CreateSyncPlanParams,
  state: SyncStateData,
  files: LocalFile[]
) => {
  const changed = new Set(params.changedPaths);
  const now = Date.now();
  return runWithConcurrency(files, HASH_CONCURRENCY, async (file) => {
    const known =
      params.reuseVerifiedHashes &&
      !changed.has(file.path) &&
      verifiedHash(file, state.files[file.path], now);
    return { ...file, contentHash: known || (await readHash(params.fs, file)) };
  });
};

// Traverse ancestors too: each listing still checks sibling aliases and unsafe paths.
const selectedPaths = (changed: readonly string[]) => {
  const selected = new Set(changed);
  changed.forEach((path) => {
    const parts = path.split('/');
    while (parts.length > 2) {
      parts.pop();
      selected.add(parts.join('/'));
    }
  });
  return selected;
};

const scanLocal = async (
  params: CreateSyncPlanParams,
  state: SyncStateData
) => {
  const { fs, rootPath, changedPaths, ignorePatterns } = params;
  const complete = async () => ({
    ...(await scanSyncTree(fs, rootPath, { ignorePatterns })),
    scoped: false,
  });
  if (!params.reuseVerifiedHashes || !changedPaths?.length || state.replay)
    return complete();
  const known = changedPaths.every((path) => {
    const stored = state.files[path];
    return confirmedLive(stored) && stored?.contentHash;
  });
  if (!known) return complete();
  const selected = selectedPaths(changedPaths);
  const tree = await scanSyncTree(fs, rootPath, { ignorePatterns, selected });
  const found = new Set(tree.files.map((file) => file.path));
  if (tree.blocked.size || !changedPaths.every((path) => found.has(path)))
    return complete();
  return { ...tree, scoped: true };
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
  if (!destructive.length) return;
  const uncertain = holdUncertainMoves(plan, state);
  const held = destructive.filter(({ path, movedTo }) => {
    const file = state.files[path];
    const interrupted = file?.pendingMoveTo && file.pendingMoveTo !== movedTo;
    return holdAll || uncertain.has(path) || file?.deletionHeld || interrupted;
  });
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

// The server stores NFC paths while macOS names files in NFD: a remote path takes the spelling of
// the one file on disk it matches. Absent or doubled spellings stay unaliased, so quarantine blocks them.
const toLocalSpellings = (
  remoteFiles: RemoteFile[],
  localPaths: string[]
): RemoteFile[] => {
  const spellings = new Map<string, Set<string>>();
  localPaths.forEach((path) => {
    const key = path.normalize('NFC');
    spellings.set(key, (spellings.get(key) ?? new Set()).add(path));
  });
  return remoteFiles.map((file) => {
    const [only, ...others] = spellings.get(file.path.normalize('NFC')) ?? [];
    return only && !others.length ? { ...file, path: only } : file;
  });
};

const observations = async (
  params: CreateSyncPlanParams,
  state: SyncStateData
) => {
  const ignore = createSyncPathIgnore(params.ignorePatterns);
  const options = feedOptions(state, ignore);
  const full = { ...params, changedPaths: undefined };
  const initial = await scanLocal(options.full ? full : params, state);
  const feed = await fetchRemoteChanges(params.api, options);
  const remoteFiles = replayFiles(state, feed.files).filter(
    (file) => !ignore(file.path)
  );
  const expand = initial.scoped && (remoteFiles.length || feed.reviewRequired);
  const tree = expand ? await scanLocal(full, state) : initial;
  const localFiles = await hashFiles(params, state, tree.files);
  // A partial listing can never establish absence, even for previously synced paths.
  const deletedLocally = tree.scoped
    ? []
    : findDeletedLocally(localFiles, state, ignore);
  return {
    localFiles,
    blocked: tree.blocked,
    directories: tree.directories,
    deletedLocally,
    remoteFiles: toLocalSpellings(
      remoteFiles,
      tree.files.map((file) => file.path)
    ),
    feed,
    ignore,
  };
};

export async function createSyncPlan(
  params: CreateSyncPlanParams
): Promise<SyncPlan> {
  const stateData = await params.state.get();
  const { feed, ignore, ...input } = await observations(params, stateData);
  const { conflicts, serverTime, checkpoint, generation, reviewRequired } =
    feed;
  const { localFiles, deletedLocally, blocked, remoteFiles } = input;
  if (
    reviewRequired &&
    !stateData.generation &&
    (localFiles.length || deletedLocally.length || blocked.size)
  )
    throw new SyncReviewRequiredError('reset');
  const plan = createPlan({ ...input, stateData, serverTime });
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
