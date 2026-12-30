import { to } from '../utils/to-error';

export class SyncReplanError extends Error {
  constructor() {
    super('Sync observations changed. Recheck before continuing.');
    this.name = 'SyncReplanError';
  }
}

export class SyncConflictError extends Error {
  constructor() {
    super('Sync conflict: review the local and remote alternatives.');
    this.name = 'SyncConflictError';
  }
}

const writers = new Map<string, Promise<void>>();

const syncPathLockKey = (path: string): string =>
  path.replace(/^\/+/, '').normalize().toLowerCase().normalize();

const withKeyedLock = async <T>(
  key: string,
  write: () => Promise<T>
): Promise<T> => {
  const previous = writers.get(key);
  let release!: () => void;
  const done = new Promise<void>((resolve) => {
    release = resolve;
  });
  writers.set(key, done);
  await previous;
  const result = await to(write)();
  release();
  if (writers.get(key) === done) writers.delete(key);
  if (result.isErr()) throw result.error;
  return result.value;
};

const withKeyedLocks = <T>(
  keys: readonly string[],
  write: () => Promise<T>
): Promise<T> => {
  const [first, ...rest] = keys;
  if (first === undefined) return write();
  return withKeyedLock(first, () => withKeyedLocks(rest, write));
};

export const withSyncPathLocks = <T>(
  paths: readonly string[],
  write: () => Promise<T>
): Promise<T> =>
  withKeyedLocks([...new Set(paths.map(syncPathLockKey))].sort(), write);

export const withSyncPathLock = <T>(
  path: string,
  write: () => Promise<T>
): Promise<T> => withKeyedLock(syncPathLockKey(path), write);
