import { SyncJournalError } from './journal-error.js';
import { closeSync, constants, fsyncSync, openSync, readFileSync, writeFileSync } from 'node:fs';
import type { SyncedFile } from 'orgnote-api';
import { to } from 'orgnote-api/utils';

interface Update {
  path: string;
  file?: SyncedFile;
}

const validUpdate = (value: unknown): value is Update => {
  if (!value || typeof value !== 'object' || !('path' in value)) return false;
  if (typeof value.path !== 'string' || !value.path.startsWith('/')) return false;
  if (!('file' in value) || value.file === undefined) return true;
  const { file } = value;
  return !!file && typeof file === 'object' &&
    'status' in file && typeof file.status === 'string' &&
    'mtime' in file && Number.isFinite(file.mtime) &&
    'size' in file && Number.isFinite(file.size);
};

export const applyUpdate = (files: Record<string, SyncedFile>, update: Update): void => {
  if (update.file) files[update.path] = update.file;
  else delete files[update.path];
};

export const createFileJournal = (filename: string) => {
  const start = () => writeFileSync(filename, '', { mode: 0o600, flush: true });

  const append = (update: Update): void => {
    if (!validUpdate(update)) throw new SyncJournalError('invalidUpdate');
    const fd = openSync(filename, constants.O_APPEND | constants.O_WRONLY);
    try {
      writeFileSync(fd, `${JSON.stringify(update)}\n`);
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
  };

  const replay = (files: Record<string, SyncedFile>): void => {
    const lines = readFileSync(filename, 'utf8').split('\n');
    // Only a newline commits a record. Never append after an interrupted tail.
    lines.pop();
    lines.forEach((line) => {
      const parsed = to(JSON.parse)(line);
      if (parsed.isErr() || !validUpdate(parsed.value))
        throw new SyncJournalError('corruptRecord');
      applyUpdate(files, parsed.value);
    });
  };

  return { start, append, replay };
};
