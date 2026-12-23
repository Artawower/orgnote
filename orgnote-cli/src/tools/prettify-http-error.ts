import { SyncBusyError } from '../sync-lock.js';
import { isAxiosError } from 'axios';

export function prettifyHttpError(error: unknown): string {
  if (error instanceof SyncBusyError) return error.message;
  if (error instanceof Error && error.message.endsWith('Review required.'))
    return 'Sync rejected. Review required.';
  if (!isAxiosError(error)) return 'check configuration and filesystem access';
  const status = error.response?.status;
  return typeof status === 'number' ? `HTTP ${status}` : 'network error';
}
