import type { ConflictStore } from '../sync/conflict-store';
import type { Ref } from 'vue';
import type { StoreDefinition } from './store';
import type { SyncPlan, SyncState, SyncStateData } from '../sync/types';
import type { FileSystem } from './file-system';

export interface SyncBinding {
  planId: string;
  epoch: string;
  fs: FileSystem;
  state: SyncState;
  conflicts?: ConflictStore;
  isCurrent: () => boolean;
}

export interface SyncStore {
  inspectConflict: (id: string) => Promise<import('../sync').ConflictReview>;
  resolveConflict: (
    request: import('../sync').ConflictResolution
  ) => Promise<void>;
  getConflictStore: () => Promise<ConflictStore | undefined>;
  getBinding: (planId: string) => SyncBinding | undefined;
  currentPlan: Ref<SyncPlan | null>;
  stateData: Ref<SyncStateData | null>;

  createPlan: () => Promise<SyncPlan | null>;
  executePlan: (plan: SyncPlan) => Promise<void>;
  sync: (changedPaths?: readonly string[]) => Promise<void>;
  requestFullVerification: () => void;
  reset: () => Promise<void>;
}

export type SyncStoreDefinition = StoreDefinition<SyncStore>;
