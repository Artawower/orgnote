import { SyncJournalError } from './journal-error.js';
import fs, {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { dirname } from 'path';
import type { SyncedFile, SyncReplay } from 'orgnote-api';
import { to } from 'orgnote-api/utils';
import { applyUpdate, createFileJournal } from './file-journal.js';
import { getStorePath } from '../tools/paths.js';

interface Store {
  feed?: { scope?: string; generation: string; checkpoint?: string; replay?: SyncReplay };
  files?: Record<string, SyncedFile>;
  verifiedAt?: number;
}

const getDefaultStore = (): Store => ({ files: {} });

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const isStore = (value: unknown): value is Store =>
  isRecord(value) && (value.files === undefined || isRecord(value.files));

export const flushParentDirectory = (file: string): void => {
  // Node cannot open directory handles for fsync on Windows.
  if (process.platform === 'win32') return;
  const fd = fs.openSync(dirname(file), 'r');
  try {
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
};

export const initStore = (
  accountName: string,
  onRecovery?: (corruptedFile: string) => void
) => {
  const storeFile = getStorePath(accountName);
  const journalPath = `${storeFile}.journal`;
  const journal = createFileJournal(journalPath);
  let store: Store | undefined;
  let recording = false;
  let failure: Error | undefined;

  const ensureStoreDir = () => mkdirSync(dirname(storeFile), { recursive: true, mode: 0o700 });

  const persist = (write: () => void): void => {
    if (failure) throw failure;
    const result = to(write)();
    if (result.isOk()) return;
    failure = result.error;
    throw failure;
  };

  const writeSnapshot = (next: Store, active = false): void => persist(() => {
    ensureStoreDir();
    const temporaryFile = `${storeFile}.tmp-${process.pid}-${Date.now()}`;
    const snapshot = active ? { ...next, journal: 1 } : next;
    writeFileSync(temporaryFile, JSON.stringify(snapshot), { mode: 0o600, flush: true });
    renameSync(temporaryFile, storeFile);
    flushParentDirectory(storeFile);
    store = next;
    recording = active;
    if (!active) rmSync(journalPath, { force: true });
  });

  const restoreCorruptedStore = (): void => {
    const corruptedFile = `${storeFile}.corrupt-${Date.now()}-${process.pid}`;
    renameSync(storeFile, corruptedFile);
    writeSnapshot(getDefaultStore());
    onRecovery?.(corruptedFile);
  };

  const readStore = (): void => {
    const readResult = to(() => readFileSync(storeFile, 'utf8'))();
    if (readResult.isErr()) {
      if ((readResult.error as NodeJS.ErrnoException).code === 'ENOENT') {
        if (existsSync(journalPath) && statSync(journalPath).size)
          throw new SyncJournalError('missingSnapshot');
        store = getDefaultStore();
        return;
      }
      throw readResult.error;
    }

    const parseResult = to(JSON.parse)(readResult.value);
    if (parseResult.isErr() || !isStore(parseResult.value)) {
      if (existsSync(journalPath)) throw new SyncJournalError('invalidSnapshot');
      restoreCorruptedStore();
      return;
    }
    const snapshot = parseResult.value;
    if (!('journal' in snapshot)) {
      store = snapshot;
      return;
    }
    const { journal: version, ...data } = snapshot;
    if (version !== 1 || !data.files) throw new SyncJournalError('invalidMarker');
    journal.replay(data.files);
    writeSnapshot(data);
  };

  const current = (): Store => {
    if (failure) throw failure;
    if (!store) readStore();
    return store!;
  };

  const get = <K extends keyof Store>(key: K): Store[K] =>
    current()[key] ?? getDefaultStore()[key];

  const set = <K extends keyof Store>(key: K, val: Store[K]): void => {
    writeSnapshot({ ...current(), [key]: val });
  };

  const updateFile = (path: string, file?: SyncedFile): void => {
    const data = current();
    const files = data.files ?? {};
    if (!recording) {
      ensureStoreDir();
      persist(() => {
        journal.start();
        flushParentDirectory(journalPath);
      });
      writeSnapshot({ ...data, files }, true);
    }
    const update = { path, file };
    persist(() => journal.append(update));
    applyUpdate(files, update);
  };

  return { get, set, updateFile, clear: () => writeSnapshot(getDefaultStore()) };
};
