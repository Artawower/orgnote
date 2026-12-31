import type { ConflictRef } from './conflict-wire';
import type { ConflictStore } from './conflict-store';
import type { FileSystem } from '../models/file-system';
import type { FileChange, SyncApiFactory } from '../remote-api';
import { isOrgNoteConfigPath } from './config-path';

export type SyncApi = ReturnType<typeof SyncApiFactory>;

export type SyncStatus =
  | 'synced'
  | 'dirty'
  | 'uploading'
  | 'downloading'
  | 'error'
  | 'pending'
  | 'conflict';

export enum SyncOperationType {
  Upload = 'upload',
  Download = 'download',
  DeleteLocal = 'deleteLocal',
  DeleteRemote = 'deleteRemote',
}

export interface SyncedFile {
  mtime: number;
  size: number;
  contentHash?: string;
  version?: number;
  status: SyncStatus;
  syncedAt?: string;
  conflictPath?: string;
  conflictId?: string;
  resolvedConflictId?: string;
  errorMessage?: string;
  deleted?: boolean;
  attemptedHash?: string;
  conflictVersion?: number;
  baseGeneration?: string;
  deletionHeld?: boolean;
  pendingMoveTo?: string;
}

export interface SyncPosition {
  checkpoint?: string;
  generation?: string;
}

export interface SyncReplay {
  checkpoint: string;
  files: RemoteFile[];
}

export interface SyncStateData extends SyncPosition {
  replay?: SyncReplay;
  files: Record<string, SyncedFile>;
}

export interface SyncState {
  get(): Promise<SyncStateData>;
  getFile(path: string): Promise<SyncedFile | null>;
  setFile(path: string, file: SyncedFile): Promise<void>;
  holdDeletions(paths: readonly string[]): Promise<void>;
  saveReplay?(replay: SyncReplay, generation: string): Promise<void>;
  setCheckpoint?(checkpoint: string, generation: string): Promise<void>;
  setSyncedAt(paths: readonly string[], syncedAt: string): Promise<void>;
  removeFile(path: string): Promise<void>;
  clear(): Promise<void>;
}

export interface PlannedDeletion {
  movedTo?: string;
  reviewed?: boolean;
  path: string;
  version: number;
  localHash?: string;
}

export interface LocalFile {
  expectedVersion?: number;
  path: string;
  mtime: number;
  size: number;
  contentHash?: string;
}

export interface UploadSnapshot extends LocalFile {
  content: Uint8Array;
  contentHash: string;
}

export type RemoteFile = Pick<
  FileChange,
  'path' | 'version' | 'deleted' | 'updatedAt' | 'contentHash'
> & {
  localHash?: string;
  intent?: 'edit-delete' | 'delete-edit' | 'recover' | 'unknown-lineage';
};

export type UploadResult =
  | { status: 'ok'; version: number }
  | { status: 'conflict'; serverVersion: number; deleted?: boolean };

export type DeleteResult = UploadResult;

export interface SyncExecutor {
  upload: (
    file: UploadSnapshot,
    expectedVersion: number
  ) => Promise<UploadResult>;
  fetchContent: (file: RemoteFile) => Promise<Uint8Array>;
  fetchRevision?: (
    file: Pick<BaseContentEntry, 'path' | 'version' | 'contentHash'> & {
      generation: string;
    }
  ) => Promise<Uint8Array | undefined>;
  deleteRemote: (
    path: string,
    expectedVersion: number
  ) => Promise<DeleteResult>;
}

export interface SyncPlan extends SyncPosition {
  conflicts?: ConflictRef[];
  received?: RemoteFile[];
  blocked?: string[];
  heldDeletions?: PlannedDeletion[];
  toUpload: LocalFile[];
  toDownload: RemoteFile[];
  toDeleteLocal: PlannedDeletion[];
  toDeleteRemote: PlannedDeletion[];
  unchangedPaths: string[];
  serverTime: string;
}

export interface SyncTask {
  path: string;
  operation: SyncOperationType;
  file?: LocalFile | RemoteFile;
}

export interface CreateSyncPlanParams {
  fs: FileSystem;
  api: SyncApi;
  state: SyncState;
  rootPath: string;
  ignorePatterns?: string[];
  enableContentHashCheck?: boolean;
  reuseVerifiedHashes?: boolean;
  changedPaths?: readonly string[];
}

export interface SyncContext {
  executor: SyncExecutor;
  state: SyncState;
  fs: FileSystem;
  serverTime: string;
  deviceName?: string;
  resolvedConflictId?: string;
  onConflictMarkers?: (path: string) => void;
  recoverableWrites?: boolean;
  isCurrent?: () => boolean;
  isDirtyFile?: (path: string) => Promise<boolean> | boolean;
  baseStore?: BaseContentStore;
  conflicts?: ConflictStore;
}

export enum MergeOutcome {
  Merged = 'merged',
  Ambiguous = 'ambiguous',
}

export interface MergeResult {
  outcome: MergeOutcome;
  mergedContent?: Uint8Array;
}

export interface BaseContentEntry {
  path: string;
  version: number;
  contentHash: string;
  content: Uint8Array;
  updatedAt: string;
}

export interface BaseContentStore {
  get(path: string): Promise<BaseContentEntry | null>;
  set(path: string, entry: BaseContentEntry): Promise<void>;
  remove(path: string): Promise<void>;
}

export interface MergeInputs {
  base: Uint8Array;
  local: Uint8Array;
  remote: Uint8Array;
}

const MERGEABLE_EXTENSIONS = new Set(['.org', '.md']);
export const MAX_MERGEABLE_SIZE_BYTES = 512 * 1024;

export const isMergeableFile = (path: string, size: number): boolean => {
  if (size > MAX_MERGEABLE_SIZE_BYTES) return false;
  if (isOrgNoteConfigPath(path)) return true;

  const lastDot = path.lastIndexOf('.');
  const extension = lastDot >= 0 ? path.substring(lastDot) : '';
  return MERGEABLE_EXTENSIONS.has(extension);
};
