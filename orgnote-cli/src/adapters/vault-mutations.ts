import { to } from 'orgnote-api/utils';
import {
  linkSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
  type Stats,
} from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { RECOVERY_DIR, type vaultPaths } from './vault-path.js';

type Paths = ReturnType<typeof vaultPaths>;

function checkUnchanged(path: string, before: Stats): void {
  const current = lstatSync(path);
  if (
    current.ino !== before.ino ||
    current.dev !== before.dev ||
    current.mtimeMs !== before.mtimeMs ||
    current.size !== before.size
  ) {
    throw new Error('Local file changed during sync');
  }
}

export const vaultMutations = ({ resolve, root }: Paths) => {
  const filePath = (path: string) => {
    const target = resolve(path);
    if (target === root) throw new Error('Cannot mutate vault root');
    return target;
  };

  const privateDir = (prefix: string) => {
    const dir = resolve(RECOVERY_DIR, true);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    return mkdtempSync(join(dir, prefix));
  };

  const recoveryPath = (path: string) => {
    const copy = join(privateDir('recovery-'), path);
    mkdirSync(dirname(copy), { recursive: true });
    return copy;
  };

  const replace = (path: string, stage: string, before?: Stats) => {
    const target = filePath(path);
    if (!before) return linkSync(stage, target);
    const backup = recoveryPath(path);
    linkSync(target, backup);
    checkUnchanged(filePath(path), before);
    renameSync(stage, target);
  };

  const writeFile = async (
    path: string,
    content: string | Uint8Array,
    encoding?: BufferEncoding
  ) => {
    const target = filePath(path);
    const bytes =
      typeof content === 'string'
        ? Buffer.from(content, encoding)
        : Buffer.from(content);
    const before = lstatSync(target, { throwIfNoEntry: false });
    if (before && readFileSync(target).equals(bytes)) return;
    mkdirSync(dirname(target), { recursive: true });
    const staging = privateDir('stage-');
    const stage = join(staging, basename(target));
    const result = to(() => {
      writeFileSync(stage, bytes, {
        flag: 'wx',
        mode: before?.mode ?? 0o600,
        flush: true,
      });
      if (!readFileSync(stage).equals(bytes))
        throw new Error('Staged content mismatch');
      replace(path, stage, before);
    })();
    rmSync(staging, { recursive: true, force: true });
    if (result.isErr()) throw result.error;
  };

  const deleteFile = async (path: string) => {
    const target = filePath(path);
    const before = lstatSync(target, { throwIfNoEntry: false });
    if (!before) return;
    if (!before.isFile()) throw new Error('Expected a regular file');
    const backup = recoveryPath(path);
    checkUnchanged(filePath(path), before);
    renameSync(target, backup);
  };

  const rename = async (path: string, newPath: string) => {
    const source = filePath(path);
    const target = filePath(newPath);
    if (lstatSync(target, { throwIfNoEntry: false }))
      throw new Error('Destination exists');
    renameSync(source, target);
  };

  return { writeFile, deleteFile, rename };
};
