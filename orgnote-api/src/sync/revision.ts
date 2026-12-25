import { HttpStatusCode, isAxiosError, type AxiosInstance } from 'axios';
import { to } from '../utils/to-error';
import { validateSyncFileResponse } from './download-response';
import { syncGenerationHeaders } from './position';
import type { SyncExecutor } from './types';

export const revisionReader =
  (api: AxiosInstance): NonNullable<SyncExecutor['fetchRevision']> =>
  async ({ path, version, contentHash, generation }) => {
    const response = await to(() =>
      api.get('/sync/history/download', {
        params: { path, version },
        responseType: 'arraybuffer',
        headers: syncGenerationHeaders(generation),
      })
    )();
    if (response.isOk())
      return validateSyncFileResponse(response.value, {
        path,
        version,
        contentHash,
      });
    const { error } = response;
    if (
      isAxiosError(error) &&
      error.response?.status === HttpStatusCode.NotFound
    )
      return;
    throw error;
  };
