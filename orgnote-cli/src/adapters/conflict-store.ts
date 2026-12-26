import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { join, relative, isAbsolute, sep } from 'node:path';
import {
  ConflictStorageError,
  verifyConflict,
  conflictId,
  expiredConflict,
} from 'orgnote-api';
import type {
  ConflictManifest,
  ConflictRecord,
  ConflictStore,
} from 'orgnote-api';
import { to } from 'orgnote-api/utils';
import { getConfigDir } from '../tools/paths.js';

const idPattern = /^[0-9a-f]{64}$/;
export const conflictDirectory = (binding: string) =>
  join(getConfigDir(), 'conflicts', binding);
const manifestName = 'manifest.json';
const privateFile = { mode: 0o600, flag: 'wx', flush: true };

const checkDirectory = (dir: string, root: string) => {
  const path = relative(realpathSync.native(root), realpathSync.native(dir));
  if (
    !lstatSync(dir).isDirectory() ||
    !(isAbsolute(path) || path === '..' || path.startsWith(`..${sep}`))
  )
    throw new ConflictStorageError();
};

const readBytes = (dir: string, name: string) => {
  const file = join(dir, name);
  if (!lstatSync(file).isFile()) throw new ConflictStorageError();
  return readFileSync(file);
};

const publish = (dir: string, record: ConflictRecord) => {
  const staging = mkdtempSync(join(dir, '.pin-'));
  const result = to(() => {
    for (const side of ['local', 'remote'] as const) {
      const content = record[side];
      if (content)
        writeFileSync(join(staging, `${side}.bin`), content, privateFile);
    }
    writeFileSync(
      join(staging, manifestName),
      JSON.stringify(record.manifest),
      privateFile
    );
    renameSync(staging, join(dir, record.manifest.id));
  })();
  if (result.isOk()) return;
  rmSync(staging, { recursive: true, force: true });
  throw result.error;
};

export const createFileConflictStore = (
  binding: string,
  root: string
): ConflictStore => {
  if (!/^v2-[a-f0-9]{64}$/.test(binding)) throw new ConflictStorageError();
  const parent = join(getConfigDir(), 'conflicts');
  const dir = conflictDirectory(binding);

  const manifestFor = async (id: string): Promise<ConflictManifest> => {
    if (!idPattern.test(id)) throw new ConflictStorageError();
    const folder = join(dir, id);
    checkDirectory(folder, root);
    const manifest: ConflictManifest = JSON.parse(
      readBytes(folder, manifestName).toString('utf8')
    );
    if (
      manifest.id !== id ||
      manifest.binding !== binding ||
      (await conflictId(manifest)) !== id
    )
      throw new ConflictStorageError();
    return manifest;
  };

  const read = async (id: string) => {
    const manifest = await manifestFor(id);
    const record: ConflictRecord = { manifest };
    for (const side of ['local', 'remote'] as const) {
      if (typeof manifest[side] !== 'string')
        record[side] = readBytes(join(dir, id), `${side}.bin`);
    }
    return verifyConflict(record, binding, id);
  };

  const update = (manifest: ConflictManifest) => {
    const folder = join(dir, manifest.id);
    const temp = join(folder, `.status-${crypto.randomUUID()}`);
    writeFileSync(temp, JSON.stringify(manifest), privateFile);
    renameSync(temp, join(folder, manifestName));
  };

  const close = async (id: string) => {
    const manifest = await manifestFor(id);
    update({ ...manifest, status: 'resolved', resolvedAt: Date.now() });
  };

  const pin = async (record: ConflictRecord) => {
    const { id } = record.manifest;
    await verifyConflict(record, binding, id);
    for (const folder of [parent, dir]) {
      mkdirSync(folder, { recursive: true, mode: 0o700 });
      checkDirectory(folder, root);
    }
    if (!existsSync(join(dir, id))) publish(dir, record);
    const saved = await read(id);
    if (
      !record.manifest.replica &&
      (saved.manifest.replica || saved.manifest.status === 'resolved')
    )
      update(record.manifest);
  };

  const list = async (indexed?: ReadonlySet<string>) => {
    if (!existsSync(dir)) return [];
    checkDirectory(parent, root);
    checkDirectory(dir, root);
    const entries = await Promise.all(
      readdirSync(dir)
        .filter((id) => idPattern.test(id) && !indexed?.has(id))
        .map(manifestFor)
    );
    const expired = entries.filter(expiredConflict);
    for (const { id } of expired) rmSync(join(dir, id), { recursive: true });
    return entries.filter((entry) => !expired.includes(entry));
  };
  return { binding, list, read, pin, close };
};
