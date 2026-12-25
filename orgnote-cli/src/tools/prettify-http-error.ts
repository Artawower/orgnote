import { SyncReviewRequiredError } from 'orgnote-api';
import { SyncBusyError } from '../sync-lock.js';
import { isAxiosError } from 'axios';

export function prettifyHttpError(error: unknown): string {
  if (error instanceof SyncBusyError || error instanceof SyncReviewRequiredError)
    return error.message;
  if (!isAxiosError(error)) return 'check configuration and filesystem access';
  const status = error.response?.status;
  return typeof status === 'number' ? `HTTP ${status}` : 'network error';
}
