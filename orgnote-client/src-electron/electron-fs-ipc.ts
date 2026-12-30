import type { BrowserWindow, OpenDialogOptions } from 'electron';
import { dialog, ipcMain } from 'electron';
import fs from 'node:fs/promises';
import path from 'node:path';
import type { DiskFile, FileSystemChange } from 'orgnote-api';
import { isMissingEntryError, runWithConcurrency, to } from 'orgnote-api/utils';
import { ELECTRON_FS_CHANNELS } from './electron-fs-channels';
import { createVaultChangeTracker, type VaultChange } from './vault-change-tracker';
import { isPathInsideRoot, limitVaultIO, VAULT_IO_CONCURRENCY } from './vault-tree';
import { createVaultWatcher, type VaultWatcher } from './vault-watcher';

const WATCH_EVENT_FAILURE_MESSAGE = 'Vault watch event failed:';

interface RegisterElectronFsIpcOptions {
  getMainWindow: () => BrowserWindow | undefined;
}

interface WatchEntry {
  watcher: VaultWatcher;
}

interface ElectronFsIpcRuntime {
  register: () => void;
  stopWatchers: () => Promise<void>;
}

const toUnixPath = (value: string): string => value.split(path.sep).join('/');

const stripRootSlash = (logicalPath: string): string => logicalPath.replace(/^\/+/, '');

const isNotFound = (error: Error): boolean => 'code' in error && error.code === 'ENOENT';

const EXISTS_CODE = 'EEXIST';
const LINK_UNSUPPORTED_CODES = new Set(['EPERM', 'ENOTSUP', 'EOPNOTSUPP', 'EXDEV', 'EMLINK', 'ENOSYS']);

type NoReplaceResult = 'moved' | 'exists';

const errorCode = (error: Error): string | undefined =>
  'code' in error && typeof error.code === 'string' ? error.code : undefined;

const selectDirectory = async (window?: BrowserWindow): Promise<string | undefined> => {
  const options: OpenDialogOptions = { properties: ['openDirectory', 'createDirectory'] };
  const result = window
    ? await dialog.showOpenDialog(window, options)
    : await dialog.showOpenDialog(options);
  if (result.canceled) return undefined;
  return result.filePaths[0];
};

const createElectronFsIpcRuntime = (
  options: RegisterElectronFsIpcOptions,
): ElectronFsIpcRuntime => {
  let rootRealPath: string | undefined;
  let nextWatchId = 1;
  const watchers = new Map<number, WatchEntry>();

  const isInsideRoot = (absolutePath: string): boolean =>
    Boolean(rootRealPath) && isPathInsideRoot(rootRealPath ?? '', absolutePath);

  const toLogicalPath = (absolutePath: string): string => {
    if (!rootRealPath) throw new Error('Electron filesystem is not mounted');
    const relativePath = path.relative(rootRealPath, absolutePath);
    if (!relativePath) return '/';
    return `/${toUnixPath(relativePath)}`;
  };

  const resolveInsideRoot = (logicalPath: string): string => {
    if (!rootRealPath) throw new Error('Electron filesystem is not mounted');
    const resolvedPath = path.resolve(rootRealPath, stripRootSlash(logicalPath));
    if (!isInsideRoot(resolvedPath)) throw new Error('Path escapes vault');
    return resolvedPath;
  };

  const resolveFileLink = async (absolutePath: string): Promise<string | undefined> => {
    const target = await to(() => fs.realpath(absolutePath))();
    if (target.isErr()) {
      if (isMissingEntryError(target.error)) return undefined;
      throw target.error;
    }
    if (!isInsideRoot(target.value)) return undefined;
    return (await fs.stat(target.value)).isFile() ? target.value : undefined;
  };

  const resolveSafePath = async (logicalPath: string, allowFileLink = false): Promise<string> => {
    let resolvedPath = resolveInsideRoot(logicalPath);
    const root = resolveInsideRoot('/');
    if (await fs.realpath(root) !== root) throw new Error('Vault root changed');
    let current = root;
    for (const segment of path.relative(root, resolvedPath).split(path.sep)) {
      current = path.join(current, segment);
      const entry = await to(() => fs.lstat(current))();
      if (entry.isErr() && isNotFound(entry.error)) break;
      if (entry.isErr()) throw entry.error;
      if (!entry.value.isSymbolicLink()) continue;
      const target = allowFileLink && current === resolvedPath && await resolveFileLink(current);
      if (!target) throw new Error('Unsafe vault symlink');
      resolvedPath = target;
      break;
    }
    if (root !== rootRealPath) throw new Error('Vault root changed');
    return resolvedPath;
  };

  const prepareDestination = async (logicalPath: string): Promise<string> => {
    const root = rootRealPath;
    const destination = await resolveSafePath(logicalPath);
    await fs.mkdir(path.dirname(destination), { recursive: true });
    if (root !== rootRealPath) throw new Error('Vault root changed');
    return resolveSafePath(logicalPath);
  };

  const toDiskFile = (absolutePath: string, stat: Awaited<ReturnType<typeof fs.stat>>): DiskFile => ({
    name: path.basename(absolutePath),
    path: toLogicalPath(absolutePath),
    type: stat.isDirectory() ? 'directory' : 'file',
    size: Number(stat.size),
    atime: Number(stat.atimeMs),
    ctime: Number(stat.ctimeMs),
    mtime: Number(stat.mtimeMs),
    uri: absolutePath,
  });

  const mountRoot = async (root: string): Promise<boolean> => {
    const realPath = await fs.realpath(root);
    const stat = await fs.stat(realPath);
    if (!stat.isDirectory()) throw new Error(`Vault root is not a directory: ${root}`);
    rootRealPath = realPath;
    return true;
  };

  const readFile = async (logicalPath: string, encoding: 'utf8' | 'binary' = 'utf8') => {
    const resolvedPath = await resolveSafePath(logicalPath, true);
    const result = await to(() => fs.readFile(resolvedPath, encoding === 'binary' ? undefined : 'utf8'))();
    if (result.isOk()) return result.value;
    // Electron drops error codes on rejected IPC calls. Only signal confirmed absence.
    if (isNotFound(result.error)) return undefined;
    throw result.error;
  };

  const writeFile = async (
    logicalPath: string,
    content: string | Uint8Array,
    encoding?: BufferEncoding,
  ): Promise<void> => {
    const resolvedPath = await prepareDestination(logicalPath);
    await fs.writeFile(resolvedPath, content, encoding);
  };

  const readDirEntry = async (absolutePath: string): Promise<DiskFile> => {
    const stat = await fs.lstat(absolutePath);
    if (!stat.isSymbolicLink()) return toDiskFile(absolutePath, stat);
    const target = await resolveFileLink(absolutePath);
    if (target) return toDiskFile(absolutePath, await fs.stat(target));
    // An omitted path would be interpreted as a local deletion by sync.
    return { ...toDiskFile(absolutePath, stat), isBrokenLink: true };
  };

  const readDir = async (logicalPath: string): Promise<DiskFile[]> => {
    const resolvedPath = await resolveSafePath(logicalPath);
    const entries = await fs.readdir(resolvedPath);
    return runWithConcurrency(entries, VAULT_IO_CONCURRENCY, (entry) =>
      limitVaultIO(() => readDirEntry(path.join(resolvedPath, entry))),
    );
  };

  const fileInfo = async (logicalPath: string): Promise<DiskFile | undefined> => {
    const resolvedPath = await resolveSafePath(logicalPath, true);
    const stat = await to(() => fs.stat(resolvedPath))();
    if (stat.isOk()) return toDiskFile(resolveInsideRoot(logicalPath), stat.value);
    if (isNotFound(stat.error)) return undefined;
    throw stat.error;
  };

  const rename = async (logicalPath: string, nextLogicalPath: string): Promise<void> => {
    const resolvedPath = await resolveSafePath(logicalPath);
    const nextPath = await prepareDestination(nextLogicalPath);
    await fs.rename(resolvedPath, nextPath);
  };

  const isSameEntry = async (first: string, second: string): Promise<boolean> => {
    const [a, b] = await Promise.all([fs.stat(first), fs.stat(second)]);
    return a.dev === b.dev && a.ino === b.ino;
  };

  const unlinkOrRollback = async (source: string, destination: string): Promise<void> => {
    const removed = await to(() => fs.unlink(source))();
    if (removed.isOk()) return;
    await fs.unlink(destination);
    throw removed.error;
  };

  const renameIntoReservation = async (
    source: string,
    destination: string,
  ): Promise<NoReplaceResult> => {
    const reserved = await to(() => fs.open(destination, 'wx'))();
    if (reserved.isErr()) {
      if (errorCode(reserved.error) === EXISTS_CODE) return 'exists';
      throw reserved.error;
    }
    await reserved.value.close();
    const moved = await to(() => fs.rename(source, destination))();
    if (moved.isOk()) return 'moved';
    await fs.rm(destination, { force: true });
    throw moved.error;
  };

  const renameExisting = async (source: string, destination: string): Promise<NoReplaceResult> => {
    if (!(await isSameEntry(source, destination))) return 'exists';
    await fs.rename(source, destination);
    return 'moved';
  };

  // A hard link fails with EEXIST instead of replacing, which plain fs.rename cannot guarantee.
  const renameNoReplace = async (
    logicalPath: string,
    nextLogicalPath: string,
  ): Promise<NoReplaceResult> => {
    const source = await resolveSafePath(logicalPath);
    const destination = await prepareDestination(nextLogicalPath);
    const linked = await to(() => fs.link(source, destination))();
    if (linked.isOk()) {
      await unlinkOrRollback(source, destination);
      return 'moved';
    }
    const code = errorCode(linked.error);
    if (code === EXISTS_CODE) return renameExisting(source, destination);
    if (code && LINK_UNSUPPORTED_CODES.has(code)) return renameIntoReservation(source, destination);
    throw linked.error;
  };

  const deleteFile = async (logicalPath: string): Promise<void> => {
    const resolvedPath = await resolveSafePath(logicalPath);
    await fs.rm(resolvedPath, { force: false });
  };

  const rmdir = async (logicalPath: string): Promise<void> => {
    const resolvedPath = await resolveSafePath(logicalPath);
    await fs.rm(resolvedPath, { recursive: true, force: false });
  };

  const mkdir = async (logicalPath: string): Promise<void> => {
    const resolvedPath = await resolveSafePath(logicalPath);
    await fs.mkdir(resolvedPath, { recursive: true });
  };

  const utime = async (
    logicalPath: string,
    atime?: string | number | Date,
    mtime?: string | number | Date,
  ): Promise<void> => {
    const resolvedPath = await resolveSafePath(logicalPath);
    await fs.utimes(resolvedPath, atime ? new Date(atime) : new Date(), mtime ? new Date(mtime) : new Date());
  };

  const copyFile = async (src: string, dest: string): Promise<void> => {
    const srcPath = await resolveSafePath(src);
    const destPath = await resolveSafePath(dest);
    await fs.copyFile(srcPath, destPath);
  };

  const toFileSystemChange = ({ absolutePath, type, mtime }: VaultChange): FileSystemChange => ({
    path: toLogicalPath(absolutePath),
    type,
    mtime,
  });

  const sendWatchEvent = (watchId: number, change: FileSystemChange): void => {
    options.getMainWindow()?.webContents.send(ELECTRON_FS_CHANNELS.watchEvent, { watchId, change });
  };

  const publishWatchChanges = (watchId: number, changes: VaultChange[]): void => {
    if (!watchers.has(watchId)) return;
    changes
      .filter((change) => isInsideRoot(change.absolutePath))
      .map(toFileSystemChange)
      .forEach((change) => sendWatchEvent(watchId, change));
  };

  const watchStart = async (): Promise<number> => {
    if (!rootRealPath) throw new Error('Electron filesystem is not mounted');
    const watchId = nextWatchId++;
    const tracker = createVaultChangeTracker(rootRealPath);
    const reportFailure = (absolutePath: string) => (error: unknown) =>
      console.error(WATCH_EVENT_FAILURE_MESSAGE, toLogicalPath(absolutePath), error);
    const watcher = createVaultWatcher({
      root: rootRealPath,
      onPathSettled: (absolutePath) => {
        void tracker
          .resolveChanges(absolutePath)
          .then((changes) => publishWatchChanges(watchId, changes))
          .catch(reportFailure(absolutePath));
      },
    });
    watchers.set(watchId, { watcher });
    await tracker.ready.catch(async (error: unknown) => {
      await watchStop(watchId);
      throw error;
    });
    return watchId;
  };

  const watchStop = async (watchId: number): Promise<void> => {
    const entry = watchers.get(watchId);
    if (!entry) return;
    watchers.delete(watchId);
    entry.watcher.close();
  };

  const register = (): void => {
    ipcMain.handle(ELECTRON_FS_CHANNELS.selectDirectory, () => selectDirectory(options.getMainWindow()));
    ipcMain.handle(ELECTRON_FS_CHANNELS.mountRoot, (_event, root: string) => mountRoot(root));
    ipcMain.handle(ELECTRON_FS_CHANNELS.readFile, (_event, logicalPath: string, encoding?: 'utf8' | 'binary') =>
      readFile(logicalPath, encoding),
    );
    ipcMain.handle(ELECTRON_FS_CHANNELS.writeFile, (_event, logicalPath: string, content: string | Uint8Array, encoding?: BufferEncoding) =>
      writeFile(logicalPath, content, encoding),
    );
    ipcMain.handle(ELECTRON_FS_CHANNELS.readDir, (_event, logicalPath: string) => readDir(logicalPath));
    ipcMain.handle(ELECTRON_FS_CHANNELS.fileInfo, (_event, logicalPath: string) => fileInfo(logicalPath));
    ipcMain.handle(ELECTRON_FS_CHANNELS.rename, (_event, logicalPath: string, nextLogicalPath: string) => rename(logicalPath, nextLogicalPath));
    ipcMain.handle(ELECTRON_FS_CHANNELS.renameNoReplace, (_event, logicalPath: string, nextLogicalPath: string) => renameNoReplace(logicalPath, nextLogicalPath));
    ipcMain.handle(ELECTRON_FS_CHANNELS.deleteFile, (_event, logicalPath: string) => deleteFile(logicalPath));
    ipcMain.handle(ELECTRON_FS_CHANNELS.rmdir, (_event, logicalPath: string) => rmdir(logicalPath));
    ipcMain.handle(ELECTRON_FS_CHANNELS.mkdir, (_event, logicalPath: string) => mkdir(logicalPath));
    ipcMain.handle(ELECTRON_FS_CHANNELS.utime, (_event, logicalPath: string, atime?: string | number | Date, mtime?: string | number | Date) =>
      utime(logicalPath, atime, mtime),
    );
    ipcMain.handle(ELECTRON_FS_CHANNELS.copyFile, (_event, src: string, dest: string) => copyFile(src, dest));
    ipcMain.handle(ELECTRON_FS_CHANNELS.watchStart, watchStart);
    ipcMain.handle(ELECTRON_FS_CHANNELS.watchStop, (_event, watchId: number) => watchStop(watchId));
  };

  const stopWatchers = async (): Promise<void> => {
    await Promise.all([...watchers.keys()].map(watchStop));
  };

  return { register, stopWatchers };
};

let runtime: ElectronFsIpcRuntime | undefined;

export const registerElectronFsIpc = (options: RegisterElectronFsIpcOptions): void => {
  runtime = createElectronFsIpcRuntime(options);
  runtime.register();
};

export const stopElectronFsWatchers = async (): Promise<void> => {
  await runtime?.stopWatchers();
};
