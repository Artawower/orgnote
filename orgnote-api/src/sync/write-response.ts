import { HttpStatusCode, isAxiosError } from 'axios';
import type { VersionConflictResponse } from '../remote-api';
import { SyncReviewRequiredError } from './review-required-error';
import type { UploadResult } from './types';

export const resolveSyncWriteError = (
  error: unknown,
  operation: 'upload' | 'delete'
): UploadResult => {
  if (
    !isAxiosError<VersionConflictResponse>(error) ||
    error.response?.status !== HttpStatusCode.Conflict
  )
    throw error;
  const { serverVersion, deleted } = error.response.data ?? {};
  if (!serverVersion) throw new SyncReviewRequiredError('rejected');
  return {
    status: 'conflict',
    serverVersion,
    ...(operation === 'upload' && { deleted }),
  };
};
