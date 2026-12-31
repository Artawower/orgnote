export { inspectConflict, type ConflictReview } from './resolution/review';
export { resolveConflict, type ConflictResolution } from './resolution/resolve';
export { settleIdenticalConflicts } from './resolution/settle';
export type { ReviewContext } from './resolution/remote';
export { replicateConflicts } from './conflict-replication';
export { revisionReader } from './revision';
export {
  ConflictStorageError,
  expiredConflict,
  recoverConflicts,
  verifyConflict,
  conflictId,
} from './conflict-store';
export type {
  ConflictStore,
  ConflictManifest,
  ConflictRecord,
  ConflictSide,
} from './conflict-store';
export { SyncProtocolError } from './protocol-error';
export { SyncScanError } from './scan-error';
export { SyncReviewRequiredError } from './review-required-error';
export {
  getSyncCheckpoint,
  requireSyncGeneration,
  syncGenerationHeaders,
} from './position';
export { resolveSyncWriteError } from './write-response';
export { captureSyncReplay } from './replay';
export { createSyncPlan } from './create-sync-plan';
export { createPlan } from './plan';
export { createMemorySyncState } from './memory-state';
export {
  createSyncPathIgnore,
  scanLocalFiles,
  findDeletedLocally,
} from './scan';
export {
  FULL_VERIFICATION_INTERVAL_MS,
  needsFullVerification,
} from './verified-hash';
export { isSyncConflictPath } from './conflict-path';
export { InvalidSyncResponseError } from './invalid-response-error';
export type { InvalidSyncResponseDetails } from './invalid-response-error';
export { fetchRemoteChanges } from './fetch';
export { InvalidSyncChangesResponseError } from './changes-response';
export type {
  InvalidSyncChangesResponseDetails,
  InvalidSyncChangesResponseReason,
} from './changes-response';
export {
  validateSyncFileResponse,
  InvalidSyncFileResponseError,
} from './download-response';
export type {
  InvalidSyncFileResponseDetails,
  InvalidSyncFileResponseReason,
} from './download-response';
export {
  recoverState,
  protectDeletionSources,
  withDeletionHolds,
  reviewHeldDeletions,
} from './recovery';
export { getOldestSyncedAt } from './utils/oldest-synced-at';
export { hashContent, hashBytes } from './utils/content-hash';

export {
  processUpload,
  processDownload,
  processDeleteLocal,
  processDeleteRemote,
  handleConflict,
  generateConflictPath,
  hasConflict,
} from './operations';

export { canReviewText as isSyncReviewText } from './merge/file-merge';
export { mergeFile, mergeText, mergeToml } from './merge';

export { SyncOperationType, MergeOutcome, isMergeableFile } from './types';

export type {
  SyncState,
  SyncStateData,
  SyncReplay,
  SyncedFile,
  SyncStatus,
  LocalFile,
  UploadSnapshot,
  PlannedDeletion,
  RemoteFile,
  UploadResult,
  DeleteResult,
  SyncPlan,
  SyncTask,
  SyncExecutor,
  SyncContext,
  CreateSyncPlanParams,
  MergeResult,
  MergeInputs,
  BaseContentEntry,
  BaseContentStore,
} from './types';
export {
  SyncReplanError,
  SyncConflictError,
  withSyncPathLock,
  withSyncPathLocks,
} from './guard';
