import { isAxiosError } from 'axios';

export function prettifyHttpError(error: unknown): string {
  if (!isAxiosError(error)) return 'check configuration and filesystem access';
  const status = error.response?.status;
  return typeof status === 'number' ? `HTTP ${status}` : 'network error';
}
