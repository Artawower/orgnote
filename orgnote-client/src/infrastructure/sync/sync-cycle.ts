import axios from 'axios';
import { to } from 'orgnote-api/utils';
import { hasWindow } from 'src/utils/platform-specific';

const retryDelays = [500, 1500];
const transientStatuses = new Set([408, 429, 500, 502, 503, 504]);

export const transientSyncFailure = (error: Error): boolean => {
  const cause = axios.isAxiosError(error) ? error : error.cause;
  if (!axios.isAxiosError(cause) || axios.isCancel(cause)) return false;
  if (cause.response) return transientStatuses.has(cause.response.status);
  return ['ERR_NETWORK', 'ETIMEDOUT', 'ECONNABORTED'].includes(cause.code ?? '');
};

export const retrySyncCycle = async (run: () => Promise<void>): Promise<void> => {
  for (const delay of retryDelays) {
    const result = await to(run)();
    if (result.isOk()) return;
    if (!transientSyncFailure(result.error)) throw result.error;
    await new Promise((resolve) => setTimeout(resolve, delay));
  }
  await run();
};

export const withSyncWriter = async <T>(run: () => Promise<T>): Promise<T> => {
  if (!hasWindow() || !navigator.locks) return run();
  return navigator.locks.request('orgnote.sync.writer', run);
};
