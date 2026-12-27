import { prepareOrgMerge } from '../adapters/org-merge-parser.js';
import { join } from 'node:path';
import { conflictDirectory, createFileConflictStore } from '../adapters/conflict-store.js';
import type {
  SyncExecutor,
  UploadSnapshot,
  RemoteFile,
  SyncPlan,
  SyncContext,
  UploadResult,
  DeleteResult,
  FileSystem,
  BaseContentStore,
} from 'orgnote-api';
import {
  captureSyncReplay,
  createSyncPlan,
  needsFullVerification,
  processUpload,
  processDownload,
  processDeleteLocal,
  processDeleteRemote,
  protectDeletionSources,
  recoverState,
  recoverConflicts,
  replicateConflicts,
  resolveSyncWriteError,
  reviewHeldDeletions,
  toRelativePath,
  validateSyncFileResponse,
} from 'orgnote-api';
import { to } from 'orgnote-api/utils';
import type { OrgNotePublishedConfig } from '../config.js';
import { createNodeFileSystem } from '../adapters/node-file-system.js';
import { createSyncState } from '../adapters/sync-state.js';
import { createFileBaseContentStore } from '../adapters/base-content-store.js';
import { getApi, type Api } from './sdk.js';
import { getLogger } from '../logger.js';
import { getSyncBinding } from '../tools/paths.js';
import FormData from 'form-data';
import pMap from 'p-map';
import { readGitignorePatterns } from '../tools/gitignore.js';

const logger = getLogger();
const DEFAULT_SYNC_CONCURRENCY = 4;

const createFormData = (file: UploadSnapshot): FormData => {
  const formData = new FormData();
  formData.append('filePath', file.path);
  formData.append('file', Buffer.from(file.content), {
    filename: file.path.split('/').pop() || 'file',
    contentType: 'application/octet-stream',
  });
  return formData;
};

const uploadFile =
  (api: Api, generation?: string) =>
  async (
    file: UploadSnapshot,
    expectedVersion: number
  ): Promise<UploadResult> => {
    const relativePath = toRelativePath(file.path);
    const formData = createFormData(file);
    const result = await to(() =>
      api.sync.uploadFile(
        relativePath,
        formData,
        file.contentHash,
        expectedVersion || undefined,
        generation
      )
    )();

    if (result.isOk()) {
      return { status: 'ok', version: result.value.data.data.version };
    }

    const conflict = resolveSyncWriteError(result.error, 'upload');
    if (file.path.endsWith('.org')) prepareOrgMerge();
    return conflict;
  };

const fetchFileContent =
  (api: Api) =>
  async (file: RemoteFile): Promise<Uint8Array> => {
    const response = await api.sync.downloadFile(file.path);
    return validateSyncFileResponse(response, file);
  };

const deleteRemoteFile =
  (api: Api, generation?: string) =>
  async (path: string, expectedVersion: number): Promise<DeleteResult> => {
    const result = await to(() => api.sync.deleteFile(path, expectedVersion, generation))();
    if (result.isOk())
      return { status: 'ok', version: result.value.data.data?.version ?? 0 };
    return resolveSyncWriteError(result.error, 'delete');
  };

export const createExecutor = (api: Api, generation?: string): SyncExecutor => ({
  upload: uploadFile(api, generation),
  fetchContent: fetchFileContent(api),
  fetchRevision: api.sync.fetchRevision,
  deleteRemote: deleteRemoteFile(api, generation),
});

const logPlanSummary = (plan: SyncPlan): void => {
  logger.info('Sync plan:');
  logger.info('  To upload: %d files', plan.toUpload.length);
  logger.info('  To download: %d files', plan.toDownload.length);
  logger.info('  To delete locally: %d files', plan.toDeleteLocal.length);
  logger.info('  To delete remotely: %d files', plan.toDeleteRemote.length);
};

const isPlanEmpty = (plan: SyncPlan): boolean =>
  plan.toUpload.length === 0 &&
  plan.toDownload.length === 0 &&
  plan.toDeleteLocal.length === 0 &&
  plan.toDeleteRemote.length === 0;

export interface SyncStats {
  uploaded: number;
  downloaded: number;
  deletedLocal: number;
  deletedRemote: number;
  errors: number;
  replicationPending?: boolean;
  snapshots?: { path: string; location: string }[];
  unresolved?: string[];
  recoveryPaths?: Record<string, string>;
}

const createStats = (): SyncStats => ({
  uploaded: 0,
  downloaded: 0,
  deletedLocal: 0,
  deletedRemote: 0,
  errors: 0,
});

const logStats = (stats: SyncStats): void => {
  logger.info('Sync completed:');
  logger.info('  Uploaded: %d', stats.uploaded);
  logger.info('  Downloaded: %d', stats.downloaded);
  logger.info('  Deleted locally: %d', stats.deletedLocal);
  logger.info('  Deleted remotely: %d', stats.deletedRemote);

  if (stats.errors > 0) {
    logger.error('  Errors: %d', stats.errors);
  }
};

export const getSyncConcurrency = (): number => {
  const concurrency = Number(process.env.SYNC_CONCURRENCY);
  return Number.isSafeInteger(concurrency) && concurrency > 0
    ? concurrency
    : DEFAULT_SYNC_CONCURRENCY;
};

export const executeWithErrorHandling = async <T>(
  items: T[],
  processor: (item: T) => Promise<void>,
  operation: string
) => {
  const results = await pMap(
    items,
    async (item) => {
      const result = await to(processor)(item);
      return result.isErr() ? result.error.name : undefined;
    },
    { concurrency: getSyncConcurrency() }
  );
  const failures = results.filter(Boolean);
  if (!failures.length) return { success: results.length, errors: 0 };
  const stale = failures.every((name) => name === 'SyncReplanError');
  if (!stale)
    logger.error('%s failed for %d files', operation, failures.length);
  return {
    success: results.length - failures.length,
    errors: failures.length,
    stale,
  };
};

const executePlan = async (plan: SyncPlan, ctx: SyncContext) => {
  const stats = createStats();
  let stale = false;
  const batch = async <T>(
    items: T[],
    process: (item: T, ctx: SyncContext) => Promise<void>,
    key: 'uploaded' | 'downloaded' | 'deletedLocal' | 'deletedRemote'
  ) => {
    const result = await executeWithErrorHandling(
      items,
      (item) => process(item, ctx),
      key
    );
    stats[key] += result.success;
    if (result.errors)
      stale = (!stats.errors || stale) && Boolean(result.stale);
    stats.errors += result.errors;
  };
  await batch(plan.toUpload, processUpload, 'uploaded');
  await batch(plan.toDownload, processDownload, 'downloaded');
  if (!stats.errors)
    await batch(plan.toDeleteLocal, processDeleteLocal, 'deletedLocal');
  if (!stats.errors)
    await batch(plan.toDeleteRemote, processDeleteRemote, 'deletedRemote');
  return { stats, stale };
};

interface SyncDependencies {
  api: Api;
  fs: FileSystem;
  state: ReturnType<typeof createSyncState>;
  baseStore: BaseContentStore;
  conflicts: ReturnType<typeof createFileConflictStore>;
  ignorePatterns: string[];
  confirmDeletions?: Parameters<typeof reviewHeldDeletions>[1];
}

export const initDependencies = (
  config: OrgNotePublishedConfig
): SyncDependencies => {
  const binding = getSyncBinding(config);
  const ignorePatterns = [...readGitignorePatterns(config.rootFolder), ...config.ignorePatterns];
  return {
    api: getApi(config),
    fs: createNodeFileSystem(config.rootFolder),
    state: createSyncState(binding, ignorePatterns),
    baseStore: createFileBaseContentStore(binding),
    conflicts: createFileConflictStore(binding, config.rootFolder),
    ignorePatterns,
  };
};

const buildSyncPlan = async (
  deps: SyncDependencies,
  force: boolean
): Promise<{ plan: SyncPlan; serverTime: string; verifiedAt?: number }> => {
  const startedAt = Date.now();
  const verifyAll =
    force || needsFullVerification(deps.state.verifiedAt(), startedAt);
  const plan = await createSyncPlan({
    fs: deps.fs,
    api: deps.api.sync,
    state: deps.state,
    rootPath: '/',
    ignorePatterns: deps.ignorePatterns,
    enableContentHashCheck: true,
    reuseVerifiedHashes: !verifyAll,
  });

  return {
    plan,
    serverTime: plan.serverTime,
    ...(verifyAll && { verifiedAt: startedAt }),
  };
};

const createSyncContext = (
  deps: SyncDependencies,
  { serverTime, generation }: SyncPlan
): SyncContext => ({
  executor: createExecutor(deps.api, generation),
  state: deps.state,
  fs: deps.fs,
  serverTime,
  baseStore: deps.baseStore,
  conflicts: deps.conflicts,
  recoverableWrites: true,
  onConflictMarkers: (path) => {
    logger.warn('Possible unresolved merge markers. Uploading the file unchanged.');
    if (process.stdout.isTTY)
      process.stdout.write(`Check merge markers: ${JSON.stringify(path)}\n`);
  },
});

const reportUnresolved = async (
  deps: SyncDependencies,
  plan: SyncPlan,
  stats: SyncStats
): Promise<void> => {
  const { files } = await deps.state.get();
  const conflicts = Object.keys(files).filter(
    (path) => files[path].status === 'conflict'
  );
  const unresolved = [...new Set([...conflicts, ...(plan.blocked ?? [])])];
  if (unresolved.length) {
    logger.warn(
      '%d unresolved conflicts or blocked paths. Review sync results.',
      unresolved.length
    );
    stats.unresolved = unresolved;
    const directory = conflictDirectory(deps.conflicts.binding);
    stats.recoveryPaths = Object.fromEntries(conflicts.map(path => {
      const { conflictId, conflictPath } = files[path];
      return [path, conflictId ? join(directory, conflictId) : conflictPath];
    }));
    stats.errors = Math.max(stats.errors, unresolved.length);
  }
};

const replicateSnapshots = async (
  deps: SyncDependencies,
  plan: SyncPlan,
  stats: SyncStats
): Promise<void> => {
  const result = await to(replicateConflicts)(plan, { ...deps, api: deps.api.http });
  if (result.isErr() || result.value.failed) {
    stats.replicationPending = true;
    logger.warn('Conflict replication failed. Check recovery storage and retry sync.');
  }
  if (result.isErr() || !result.value.available.length) return;
  const directory = conflictDirectory(deps.conflicts.binding);
  stats.snapshots = result.value.available.map(({ path, id }) => ({
    path,
    location: join(directory, id),
  }));
};

const runPlan = async (
  deps: SyncDependencies,
  allowRetry: boolean
): Promise<SyncStats> => {
  // A stale retry rehashes everything: the stat shortcut may be what went stale.
  const { plan, serverTime, verifiedAt } = await buildSyncPlan(deps, !allowRetry);
  await protectDeletionSources(plan, deps.state);
  if (plan.heldDeletions?.length) {
    if (deps.confirmDeletions) await reviewHeldDeletions(plan, deps.confirmDeletions);
  }
  logPlanSummary(plan);
  deps.state.pinGeneration(plan.generation);
  const ctx = createSyncContext(deps, plan);
  const { stats, stale } = await executePlan(plan, ctx);
  if (stale && allowRetry) return runPlan(deps, false);
  await replicateSnapshots(deps, plan, stats);
  await reportUnresolved(deps, plan, stats);
  if (stats.errors) await captureSyncReplay(plan, deps.state);
  if (!stats.errors && plan.unchangedPaths.length)
    await deps.state.setSyncedAt(plan.unchangedPaths, serverTime);
  if (!stats.errors && plan.checkpoint && plan.generation)
    await deps.state.setCheckpoint?.(plan.checkpoint, plan.generation);
  // Unwatched runs trust unchanged stats only after a fully hashed run succeeded.
  if (!stats.errors && verifiedAt) deps.state.markVerified(verifiedAt);
  if (!stats.errors && !stats.replicationPending && isPlanEmpty(plan))
    logger.info('Everything is up to date.');
  logStats(stats);
  return stats;
};

export const syncFiles = async (
  config: OrgNotePublishedConfig,
  confirmDeletions?: SyncDependencies['confirmDeletions']
): Promise<SyncStats> => {
  const deps = initDependencies(config);
  await recoverState(deps.state);
  await recoverConflicts(deps.state, deps.conflicts);
  return runPlan({ ...deps, confirmDeletions }, true);
};
