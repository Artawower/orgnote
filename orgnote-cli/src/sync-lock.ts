import { mkdirSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { getConfigDir } from './tools/paths.js';

export class SyncBusyError extends Error {}

const SQLITE_BUSY = 5;

const openLock = (root: string): DatabaseSync => {
  const { dev, ino } = statSync(root, { bigint: true });
  const dir = join(getConfigDir(), 'locks');
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  // Bundlers that predate node:sqlite strip its prefix, so it is resolved at runtime.
  const sqlite: typeof import('node:sqlite') = createRequire(import.meta.url)('node:sqlite');
  return new sqlite.DatabaseSync(join(dir, `${dev}-${ino}.db`));
};

const isBusy = (error: unknown): boolean => (error as { errcode?: number }).errcode === SQLITE_BUSY;

const acquire = (db: DatabaseSync): void => {
  db.exec('PRAGMA busy_timeout = 0');
  try {
    db.exec('BEGIN IMMEDIATE');
  } catch (error) {
    throw isBusy(error) ? new SyncBusyError('Another sync owns this vault') : error;
  }
};

export const withSyncLock = async <T>(root: string, run: () => Promise<T>): Promise<T> => {
  const db = openLock(root);
  try {
    acquire(db);
    return await run();
  } finally {
    // Closing (including on process death) releases the OS lock without stale PID files.
    db.close();
  }
};
