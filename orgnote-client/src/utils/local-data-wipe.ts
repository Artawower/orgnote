import { isPresent, to } from 'orgnote-api/utils';
import { SIMPLE_FS_NAME } from 'src/infrastructure/file-systems/simple-fs';
import { ORGNOTE_DATABASE_NAME } from 'src/infrastructure/repositories/create-database';
import { LEGACY_PERSISTED_STORE_KEYS, ORGNOTE_STORAGE_PREFIX } from 'src/stores/persisted-store-key';

export const LOCAL_DATA_WIPE_PREPARE = `${ORGNOTE_STORAGE_PREFIX}local-data-wipe.prepare`;
export const LOCAL_DATA_WIPE_BARRIER = `${ORGNOTE_STORAGE_PREFIX}local-data-wipe`;
const ORGNOTE_DATABASES = [ORGNOTE_DATABASE_NAME, SIMPLE_FS_NAME];
const BLOCKED_TIMEOUT_MS = 10_000;
export const PREPARATION_TTL_MS = 60_000;
const HEARTBEAT_MS = 10_000;
const WIPE_LOCK = 'orgnote.local-data-wipe';

export class LocalDataWipeBlockedError extends Error {
  constructor(readonly database: string) {
    super('Close other OrgNote tabs and windows, then reload to finish clearing local data.');
    this.name = 'LocalDataWipeBlockedError';
  }
}

export class LocalDataWipeUnsupportedError extends Error {
  constructor() {
    super('This browser cannot coordinate OrgNote tabs, so local data cannot be cleared here safely.');
    this.name = 'LocalDataWipeUnsupportedError';
  }
}

export class LocalDataWipeBusyError extends Error {
  constructor() {
    super('Another OrgNote tab or window is already clearing local data.');
    this.name = 'LocalDataWipeBusyError';
  }
}

interface Preparation {
  owner: string;
  at: number;
}

const hasStorage = (): boolean => typeof localStorage !== 'undefined';

const readJson = <T>(key: string, isValid: (value: unknown) => value is T): T | undefined => {
  const raw = hasStorage() ? localStorage.getItem(key) : null;
  if (!isPresent(raw)) return undefined;
  const parsed = to(() => JSON.parse(raw) as unknown)();
  return parsed.isOk() && isValid(parsed.value) ? parsed.value : undefined;
};

const storedKeys = (): string[] =>
  Array.from({ length: localStorage.length }, (_, index) => localStorage.key(index)).filter(isPresent);

const ownedKeysExceptBarrier = (): string[] => [
  ...LEGACY_PERSISTED_STORE_KEYS,
  ...storedKeys().filter((key) => key.startsWith(ORGNOTE_STORAGE_PREFIX) && key !== LOCAL_DATA_WIPE_BARRIER),
];

const isPreparation = (value: unknown): value is Preparation =>
  typeof value === 'object' &&
  isPresent(value) &&
  typeof (value as Preparation).owner === 'string' &&
  typeof (value as Preparation).at === 'number';

const readPreparation = (): Preparation | undefined => readJson(LOCAL_DATA_WIPE_PREPARE, isPreparation);

const isLive = (preparation?: Preparation): preparation is Preparation =>
  isPresent(preparation) && Date.now() - preparation.at < PREPARATION_TTL_MS;

const writePreparation = (owner: string): void =>
  localStorage.setItem(LOCAL_DATA_WIPE_PREPARE, JSON.stringify({ owner, at: Date.now() }));

const holdsLiveClaim = (owner: string): boolean => {
  const snapshot = readPreparation();
  return isLive(snapshot) && snapshot.owner === owner;
};

const hasWipeLock = (): boolean =>
  typeof navigator !== 'undefined' && typeof navigator.locks?.request === 'function';

const withWipeLock = <T>(run: () => T | Promise<T>): Promise<T> =>
  hasWipeLock()
    ? navigator.locks.request(WIPE_LOCK, async () => run())
    : Promise.reject(new LocalDataWipeUnsupportedError());

export const isLocalDataWipePending = (): boolean =>
  hasStorage() && isPresent(localStorage.getItem(LOCAL_DATA_WIPE_BARRIER));

export const isSyncFrozen = (): boolean => isLive(readPreparation()) || isLocalDataWipePending();

export interface WipePreparation {
  owner: string;
  stop: () => void;
  isLost: () => boolean;
}

const startHeartbeat = (owner: string): WipePreparation => {
  let lost = false;
  const timer = setInterval(() => void renewOrLose(), HEARTBEAT_MS);
  const stop = () => clearInterval(timer);
  const renewOrLose = () =>
    withWipeLock(() => {
      if (lost) return;
      if (holdsLiveClaim(owner)) return writePreparation(owner);
      lost = true;
      stop();
    });
  return { owner, stop, isLost: () => lost || !holdsLiveClaim(owner) };
};

export const prepareLocalDataWipe = (): Promise<WipePreparation> =>
  withWipeLock(() => {
    if (isLive(readPreparation()) || isLocalDataWipePending()) throw new LocalDataWipeBusyError();
    const owner = crypto.randomUUID();
    writePreparation(owner);
    return startHeartbeat(owner);
  });

export const cancelLocalDataWipe = ({ owner, stop }: WipePreparation): Promise<void> =>
  withWipeLock(() => {
    stop();
    if (readPreparation()?.owner === owner) localStorage.removeItem(LOCAL_DATA_WIPE_PREPARE);
  });

export const commitLocalDataWipe = (preparation: WipePreparation): Promise<boolean> =>
  withWipeLock(() => {
    preparation.stop();
    if (preparation.isLost() || isLocalDataWipePending()) return false;
    localStorage.setItem(LOCAL_DATA_WIPE_BARRIER, String(Date.now()));
    return true;
  });

export const clearStalePreparation = async (): Promise<void> => {
  if (!hasWipeLock()) return;
  await withWipeLock(() => {
    if (isLocalDataWipePending() || isLive(readPreparation())) return;
    localStorage.removeItem(LOCAL_DATA_WIPE_PREPARE);
  });
};

export const reloadOnLocalDataWipe = (reload: () => void): void =>
  window.addEventListener('storage', (event) => {
    if (event.key === LOCAL_DATA_WIPE_BARRIER && isPresent(event.newValue)) reload();
  });

const deleteDatabase = (name: string, blockedTimeoutMs: number): Promise<void> =>
  new Promise((resolve, reject) => {
    const request = indexedDB.deleteDatabase(name);
    let timer: ReturnType<typeof setTimeout> | undefined;
    request.onblocked = () => {
      timer ??= setTimeout(() => reject(new LocalDataWipeBlockedError(name)), blockedTimeoutMs);
    };
    request.onsuccess = () => {
      clearTimeout(timer);
      resolve();
    };
    request.onerror = () => {
      clearTimeout(timer);
      reject(request.error);
    };
  });

export interface WipeOptions {
  blockedTimeoutMs?: number;
  releaseFolderAccess?: () => Promise<void>;
}

const removeLocalDataThenBarrier = async ({
  blockedTimeoutMs = BLOCKED_TIMEOUT_MS,
  releaseFolderAccess = async () => undefined,
}: WipeOptions): Promise<void> => {
  await releaseFolderAccess();
  await Promise.all(ORGNOTE_DATABASES.map((name) => deleteDatabase(name, blockedTimeoutMs)));
  ownedKeysExceptBarrier().forEach((key) => localStorage.removeItem(key));
  localStorage.removeItem(LOCAL_DATA_WIPE_BARRIER);
};

// The barrier is re-read under the lock: a tab that reloads after another tab finished removes nothing.
export const completeLocalDataWipe = (options: WipeOptions = {}): Promise<void> =>
  withWipeLock(async () => {
    if (!isLocalDataWipePending()) return;
    await removeLocalDataThenBarrier(options);
  });
