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

export const withSyncPathLock = async <T>(
  path: string,
  write: () => Promise<T>
): Promise<T> => {
  const key = path.replace(/^\/+/, '').normalize().toLowerCase();
  const previous = writers.get(key);
  let release!: () => void;
  const done = new Promise<void>((resolve) => {
    release = resolve;
  });
  writers.set(key, done);
  await previous;
  try {
    return await write();
  } finally {
    release();
    if (writers.get(key) === done) writers.delete(key);
  }
};
