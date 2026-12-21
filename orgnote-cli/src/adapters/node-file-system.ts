import {
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmdirSync,
  utimesSync,
  type Stats,
} from 'node:fs';
import { basename, join, posix } from 'node:path';
import { toAbsolutePath, type FileSystem, type DiskFile } from 'orgnote-api';
import { checkNames, vaultPaths } from './vault-path.js';
import { vaultMutations } from './vault-mutations.js';

const diskFile = (path: string, stat: Stats): DiskFile => ({
  name: basename(path),
  path: toAbsolutePath(path),
  type: stat.isDirectory() ? 'directory' : 'file',
  size: stat.size,
  atime: stat.atimeMs,
  ctime: stat.ctimeMs,
  mtime: stat.mtimeMs,
});

export const createNodeFileSystem = (rootPath: string): FileSystem => {
  const paths = vaultPaths(rootPath);
  const { resolve, root } = paths;
  const stat = (path: string) =>
    lstatSync(resolve(path), { throwIfNoEntry: false });

  const readDir = async (path: string) => {
    const dir = resolve(path);
    const names = readdirSync(dir);
    checkNames(names);
    return names.map((name) => {
      const relative = posix.join(path, name);
      const entry = lstatSync(join(dir, name));
      const file = diskFile(relative, entry);
      if (entry.isSymbolicLink()) return { ...file, isBrokenLink: true };
      if (!entry.isFile() && !entry.isDirectory())
        throw new Error('Unsupported vault entry');
      return file;
    });
  };

  return {
    ...vaultMutations(paths),
    readDir,
    readFile: async <T extends 'utf8' | 'binary', R>(
      path: string,
      encoding?: T
    ) => {
      const bytes = readFileSync(resolve(path));
      return (encoding === 'binary' ? bytes : bytes.toString('utf8')) as R;
    },
    fileInfo: async (path) => {
      const entry = stat(path);
      return entry && diskFile(path, entry);
    },
    rmdir: async (path) => {
      const dir = resolve(path);
      if (dir === root) throw new Error('Cannot remove vault root');
      rmdirSync(dir);
    },
    mkdir: async (path) => {
      mkdirSync(resolve(path), { recursive: true });
    },
    isDirExist: async (path) => stat(path)?.isDirectory() ?? false,
    isFileExist: async (path) => stat(path)?.isFile() ?? false,
    utimeSync: async (path, atime, mtime) => {
      utimesSync(resolve(path), atime ?? new Date(), mtime ?? new Date());
    },
  };
};
