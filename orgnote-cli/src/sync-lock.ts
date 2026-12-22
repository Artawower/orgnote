import { mkdirSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import type { Database } from 'sqlite3';
import { getConfigDir } from './tools/paths.js';

export class SyncBusyError extends Error {}

const openLock = (root: string): Promise<Database> => {
  const { dev, ino } = statSync(root, { bigint: true });
  const dir = join(getConfigDir(), 'locks');
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  // Keep the native binding outside the bundled CLI.
  const sqlite: typeof import('sqlite3') = createRequire(import.meta.url)('sqlite3');
  return new Promise((resolve, reject) => {
    const db = new sqlite.Database(join(dir, `${dev}-${ino}.db`), error =>
      error ? reject(error) : resolve(db)
    );
  });
};

const acquire = (db: Database): Promise<void> => new Promise((resolve, reject) => {
  db.configure('busyTimeout', 0);
  db.exec('BEGIN IMMEDIATE', error => {
    if (!error) return resolve();
    const busy = 'code' in error && error.code === 'SQLITE_BUSY';
    reject(busy ? new SyncBusyError('Another sync owns this vault') : error);
  });
});

export const withSyncLock = async <T>(root: string, run: () => Promise<T>): Promise<T> => {
  const db = await openLock(root);
  try {
    await acquire(db);
    return await run();
  } finally {
    // Closing (including on process death) releases the OS lock without stale PID files.
    await new Promise<void>((resolve, reject) => db.close(error => error ? reject(error) : resolve()));
  }
};
