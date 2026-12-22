import { to } from 'orgnote-api/utils';
import { createHash, randomUUID } from 'node:crypto';
import {
  mkdirSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
} from 'node:fs';
import { join, relative, isAbsolute, sep } from 'node:path';
import { zip } from 'zip-a-folder';
import { getLogger } from './logger.js';

const archiveName = /^\d{13}-[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}\.zip$/;

export async function backupDirectory(
  dirPath: string,
  backupDir?: string,
  backupCount = 20
): Promise<void> {
  if (!backupDir || backupCount === 0) {
    getLogger().warn('Local sync backups are disabled');
    return;
  }
  if (!Number.isSafeInteger(backupCount) || backupCount < 0) {
    throw new Error('Invalid backup count');
  }
  const root = realpathSync.native(dirPath);
  mkdirSync(backupDir, { recursive: true, mode: 0o700 });
  const dir = realpathSync.native(backupDir);
  const destination = relative(root, dir);
  if (
    !isAbsolute(destination) &&
    destination !== '..' &&
    !destination.startsWith(`..${sep}`)
  ) {
    throw new Error('Backup directory must be outside the vault');
  }
  const prefix = `orgnote-${createHash('sha256').update(root).digest('hex')}-`;
  const name = `${prefix}${Date.now()}-${randomUUID()}.zip`;
  await publishBackup(root, join(dir, name));
  pruneBackups(dir, { prefix, name }, backupCount);
}

async function publishBackup(root: string, target: string): Promise<void> {
  const staging = `${target}.partial`;
  const result = await to(async () => {
    await zip(root, staging);
    renameSync(staging, target);
  })();
  rmSync(staging, { force: true });
  if (result.isErr()) throw result.error;
}

function pruneBackups(
  dir: string,
  archive: { prefix: string; name: string },
  count: number
): void {
  const { prefix, name } = archive;
  readdirSync(dir, { withFileTypes: true })
    .filter(
      (entry) =>
        entry.isFile() && entry.name !== name && entry.name.startsWith(prefix)
    )
    .map((entry) => entry.name)
    .filter((file) => archiveName.test(file.slice(prefix.length)))
    .sort()
    .reverse()
    .slice(count - 1)
    .forEach((file) => rmSync(join(dir, file)));
}
