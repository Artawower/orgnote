import type { LocalFile, PlannedDeletion, RemoteFile, SyncOperationType } from 'orgnote-api';

export interface SyncQueueTask {
  type: SyncOperationType;
  data: LocalFile | RemoteFile | PlannedDeletion;
  serverTime: string;
  planId: string;
}
