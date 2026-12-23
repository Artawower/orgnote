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
import type { VersionConflictResponse } from 'orgnote-api/remote-api';
import {
  captureSyncReplay,
  createSyncPlan,
  processUpload,
  processDownload,
  processDeleteLocal,
  processDeleteRemote,
  recoverState,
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
import axios, { type AxiosError } from 'axios';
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

const isConflictError = (
  error: unknown
): error is AxiosError<VersionConflictResponse> =>
  axios.isAxiosError(error) && error.response?.status === 409;

const extractConflictVersion = (
  error: AxiosError<VersionConflictResponse>
): number => {
  const version = error.response?.data?.serverVersion;
  if (!version) throw new Error('Sync rejected. Review required.');
  return version;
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

    if (isConflictError(result.error)) {
      return {
        status: 'conflict',
        serverVersion: extractConflictVersion(result.error),
        deleted: result.error.response?.data?.deleted,
      };
    }
    throw result.error;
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
    if (isConflictError(result.error)) {
      return {
        status: 'conflict',
        serverVersion: extractConflictVersion(result.error),
      };
    }
    throw result.error;
  };

export const createExecutor = (api: Api, generation?: string): SyncExecutor => ({
  upload: uploadFile(api, generation),
  fetchContent: fetchFileContent(api),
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
  unresolved?: string[];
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
  ignorePatterns: string[];
  confirmDeletions?: Parameters<typeof reviewHeldDeletions>[1];
}

const initDependencies = (
  config: OrgNotePublishedConfig
): SyncDependencies => ({
  api: getApi(config),
  fs: createNodeFileSystem(config.rootFolder),
  state: createSyncState(getSyncBinding(config), config.ignorePatterns),
  baseStore: createFileBaseContentStore(getSyncBinding(config)),
  ignorePatterns: config.ignorePatterns,
});

const buildSyncPlan = async (
  deps: SyncDependencies
): Promise<{ plan: SyncPlan; serverTime: string }> => {
  const plan = await createSyncPlan({
    fs: deps.fs,
    api: deps.api.sync,
    state: deps.state,
    rootPath: '/',
    ignorePatterns: deps.ignorePatterns,
    enableContentHashCheck: true,
  });

  return { plan, serverTime: plan.serverTime };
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
  recoverableWrites: true,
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
    stats.errors = Math.max(stats.errors, unresolved.length);
  }
};

const runPlan = async (
  deps: SyncDependencies,
  allowRetry: boolean
): Promise<SyncStats> => {
  const { plan, serverTime } = await buildSyncPlan(deps);
  if (plan.heldDeletions?.length) {
    await deps.state.holdDeletions(plan.heldDeletions.map((file) => file.path));
    if (deps.confirmDeletions) await reviewHeldDeletions(plan, deps.confirmDeletions);
  }
  logPlanSummary(plan);
  deps.state.pinGeneration(plan.generation);
  const ctx = createSyncContext(deps, plan);
  const { stats, stale } = await executePlan(plan, ctx);
  if (stale && allowRetry) return runPlan(deps, false);
  await reportUnresolved(deps, plan, stats);
  if (stats.errors) await captureSyncReplay(plan, deps.state);
  if (!stats.errors && plan.unchangedPaths.length)
    await deps.state.setSyncedAt(plan.unchangedPaths, serverTime);
  if (!stats.errors && plan.checkpoint && plan.generation)
    await deps.state.setCheckpoint?.(plan.checkpoint, plan.generation);
  if (!stats.errors && isPlanEmpty(plan))
    logger.info('Everything is up to date.');
  logStats(stats);
  return stats;
};

export const syncFiles = async (
  config: OrgNotePublishedConfig,
  confirmDeletions?: SyncDependencies['confirmDeletions']
): Promise<SyncStats> => {
  const ignorePatterns = [
    ...readGitignorePatterns(config.rootFolder),
    ...config.ignorePatterns,
  ];
  const deps = initDependencies({ ...config, ignorePatterns });
  await recoverState(deps.state);
  return runPlan({ ...deps, confirmDeletions }, true);
};
