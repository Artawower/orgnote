import { EventEmitter } from 'node:events';
import nodeFs from 'node:fs';
import fs from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import type { DiskFile, FileSystemChange } from 'orgnote-api';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { ELECTRON_FS_CHANNELS } from './electron-fs-channels';

type IpcHandler = (event: unknown, ...args: unknown[]) => unknown;
type NativeWatchListener = (eventType: nodeFs.WatchEventType, fileName: string | null) => void;

const ipcHandlers = vi.hoisted(() => new Map<string, IpcHandler>());

vi.mock('electron', () => ({
  dialog: { showOpenDialog: vi.fn() },
  ipcMain: {
    handle: (channel: string, handler: IpcHandler) => ipcHandlers.set(channel, handler),
  },
}));

const VAULT_DIRECTORIES = 20;
const FILES_PER_DIRECTORY = 25;
const EVENT_TIMEOUT = 5000;
const SETTLE_DELAY = 600;
const PROBE_INTERVAL = 150;
const BURST_WRITES = 5;
const BURST_WRITE_GAP = 40;
const IS_SINGLE_HANDLE_PLATFORM = process.platform !== 'linux';
const NO_EXECUTE_MODE = 0o600;
const DEFAULT_DIRECTORY_MODE = 0o755;

interface WatchEventPayload {
  watchId: number;
  change: FileSystemChange;
}

interface FakeNativeWatcher {
  watcher: EventEmitter & { close: ReturnType<typeof vi.fn> };
  emit: NativeWatchListener;
}

const sentEvents: WatchEventPayload[] = [];
const mainWindow = {
  webContents: {
    send: (_channel: string, payload: WatchEventPayload) => sentEvents.push(payload),
  },
};

let vaultPath: string;
let outsidePath: string;
let watchId: number | undefined;

const invoke = (channel: string, ...args: unknown[]): unknown => {
  const handler = ipcHandlers.get(channel);
  if (!handler) throw new TypeError(`IPC handler is not registered: ${channel}`);
  return handler({}, ...args);
};

const writeNotes = async (directory: string, count: number): Promise<void> => {
  await fs.mkdir(directory, { recursive: true });
  const files = Array.from({ length: count }, (_, index) => path.join(directory, `note-${index}.org`));
  await Promise.all(files.map((file) => fs.writeFile(file, '* note')));
};

const createVault = async (): Promise<string> => {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'orgnote-vault-')));
  const directories = Array.from({ length: VAULT_DIRECTORIES }, (_, index) => path.join(root, `dir-${index}`));
  await Promise.all(directories.map((directory) => writeNotes(directory, FILES_PER_DIRECTORY)));
  return root;
};

const spyOnNativeWatch = () => {
  const spy = vi.spyOn(nodeFs, 'watch');
  syncBuiltinESMExports();
  return spy;
};

const mockNativeWatch = (): FakeNativeWatcher => {
  const watcher = Object.assign(new EventEmitter(), { close: vi.fn() });
  const listeners: NativeWatchListener[] = [];
  spyOnNativeWatch().mockImplementation(((_root: string, _options: unknown, listener: NativeWatchListener) => {
    listeners.push(listener);
    return watcher;
  }) as unknown as typeof nodeFs.watch);
  return {
    watcher,
    emit: (eventType, fileName) => listeners.forEach((listener) => listener(eventType, fileName)),
  };
};

const startWatch = async (): Promise<number> => {
  await invoke(ELECTRON_FS_CHANNELS.mountRoot, vaultPath);
  watchId = (await invoke(ELECTRON_FS_CHANNELS.watchStart)) as number;
  return watchId;
};

const changesFor = (logicalPath: string): FileSystemChange[] =>
  sentEvents
    .filter((event) => event.watchId === watchId && event.change.path === logicalPath)
    .map((event) => event.change);

const waitForChange = (predicate: (change: FileSystemChange) => boolean) =>
  vi.waitFor(
    () => {
      const found = sentEvents.find((event) => event.watchId === watchId && predicate(event.change));
      if (!found) throw new Error('Expected watch event was not sent');
      return found.change;
    },
    { timeout: EVENT_TIMEOUT },
  );

const settle = () => new Promise((resolve) => setTimeout(resolve, SETTLE_DELAY));

const waitForNativeStream = () =>
  vi.waitFor(
    () => {
      nodeFs.appendFileSync(path.join(vaultPath, 'stream-probe.org'), '* probe\n');
      if (!sentEvents.some((event) => event.change.path === '/stream-probe.org')) {
        throw new Error('Native watch stream is not delivering events yet');
      }
    },
    { timeout: EVENT_TIMEOUT, interval: PROBE_INTERVAL },
  );

const startLiveWatch = async (): Promise<void> => {
  await startWatch();
  await waitForNativeStream();
  await settle();
  sentEvents.length = 0;
};

beforeEach(async () => {
  vi.resetModules();
  ipcHandlers.clear();
  sentEvents.length = 0;
  vaultPath = await createVault();
  outsidePath = await fs.mkdtemp(path.join(os.tmpdir(), 'orgnote-outside-'));
  const { registerElectronFsIpc } = await import('./electron-fs-ipc');
  registerElectronFsIpc({ getMainWindow: () => mainWindow as never });
});

afterEach(async () => {
  if (watchId !== undefined) await invoke(ELECTRON_FS_CHANNELS.watchStop, watchId);
  watchId = undefined;
  vi.restoreAllMocks();
  syncBuiltinESMExports();
  await fs.rm(vaultPath, { recursive: true, force: true });
  await fs.rm(outsidePath, { recursive: true, force: true });
});

test.runIf(IS_SINGLE_HANDLE_PLATFORM)(
  'watchStart opens a single native watcher regardless of the number of files',
  async () => {
    const watchSpy = spyOnNativeWatch();

    await startLiveWatch();

    expect(watchSpy).toHaveBeenCalledTimes(1);
  },
);

test('watchStart reports a created file as a logical vault path', async () => {
  await startLiveWatch();

  await fs.writeFile(path.join(vaultPath, 'dir-1', 'created.org'), '* created');

  const change = await waitForChange((item) => item.path === '/dir-1/created.org');
  expect(change.type).toBe('create');
});

test('watchStart reports a change of an existing file as modify with its mtime', async () => {
  await startLiveWatch();

  await fs.appendFile(path.join(vaultPath, 'dir-2', 'note-3.org'), '\n** updated');

  const change = await waitForChange((item) => item.path === '/dir-2/note-3.org');
  expect(change.type).toBe('modify');
  expect(change.mtime).toEqual(expect.any(Number));
});

test('watchStart reports a deleted file', async () => {
  await startLiveWatch();

  await fs.rm(path.join(vaultPath, 'dir-3', 'note-4.org'));

  const change = await waitForChange((item) => item.path === '/dir-3/note-4.org');
  expect(change.type).toBe('delete');
});

test('watchStart coalesces a burst of writes into a single change', async () => {
  await startLiveWatch();
  const notePath = path.join(vaultPath, 'dir-5', 'note-1.org');

  for (const index of Array.from({ length: BURST_WRITES }, (_, value) => value)) {
    await fs.appendFile(notePath, `\n** part ${index}`);
    await new Promise((resolve) => setTimeout(resolve, BURST_WRITE_GAP));
  }
  await waitForChange((item) => item.path === '/dir-5/note-1.org');
  await settle();

  expect(changesFor('/dir-5/note-1.org')).toHaveLength(1);
});

test('watchStart reports nested files of a directory moved into the vault', async () => {
  await writeNotes(path.join(outsidePath, 'project', 'nested'), 2);
  await startLiveWatch();

  await fs.rename(path.join(outsidePath, 'project'), path.join(vaultPath, 'project'));

  const change = await waitForChange((item) => item.path === '/project/nested/note-1.org');
  expect(change.type).toBe('create');
});

test('watchStart reports nested files as deleted when a directory is moved out of the vault', async () => {
  await startLiveWatch();

  await fs.rename(path.join(vaultPath, 'dir-6'), path.join(outsidePath, 'dir-6'));

  const change = await waitForChange((item) => item.path === '/dir-6/note-2.org');
  expect(change.type).toBe('delete');
});

test('watchStart does not report a deletion when stat fails with a non-missing error', async () => {
  const native = mockNativeWatch();
  const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);
  const accessDenied = Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' });
  await startWatch();
  vi.spyOn(fs, 'stat').mockRejectedValue(accessDenied);
  vi.spyOn(fs, 'lstat').mockRejectedValue(accessDenied);

  native.emit('change', 'dir-7/note-0.org');
  await settle();

  expect(changesFor('/dir-7/note-0.org')).toEqual([]);
  expect(consoleError).toHaveBeenCalledWith(expect.any(String), expect.any(String), accessDenied);
});

test('watchStart logs native watcher errors instead of crashing the main process', async () => {
  const native = mockNativeWatch();
  const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);
  const emfile = Object.assign(new Error('EMFILE: too many open files, watch'), { code: 'EMFILE' });

  await startWatch();

  expect(() => native.watcher.emit('error', emfile)).not.toThrow();
  expect(consoleError).toHaveBeenCalledWith(expect.any(String), emfile);
});

test('watchStop closes the native watcher and drops pending changes', async () => {
  const native = mockNativeWatch();
  const id = await startWatch();

  native.emit('change', 'dir-8/note-0.org');
  await invoke(ELECTRON_FS_CHANNELS.watchStop, id);
  watchId = undefined;
  await settle();

  expect(native.watcher.close).toHaveBeenCalledTimes(1);
  expect(sentEvents).toEqual([]);
});

test('watchStart closes the native watcher when the initial vault scan fails', async () => {
  const native = mockNativeWatch();
  const scanFailure = Object.assign(new Error('EIO: i/o error, scandir'), { code: 'EIO' });
  await invoke(ELECTRON_FS_CHANNELS.mountRoot, vaultPath);
  vi.spyOn(fs, 'readdir').mockRejectedValue(scanFailure);

  await expect(invoke(ELECTRON_FS_CHANNELS.watchStart)).rejects.toBe(scanFailure);

  expect(native.watcher.close).toHaveBeenCalledTimes(1);
});

const readDirEntries = async (logicalPath: string): Promise<DiskFile[]> => {
  await invoke(ELECTRON_FS_CHANNELS.mountRoot, vaultPath);
  return (await invoke(ELECTRON_FS_CHANNELS.readDir, logicalPath)) as DiskFile[];
};

const readDirNames = async (logicalPath: string): Promise<string[]> => {
  const entries = await readDirEntries(logicalPath);
  return entries.map((entry) => entry.name).sort();
};

const findEntry = async (logicalPath: string, name: string): Promise<DiskFile | undefined> => {
  const entries = await readDirEntries(logicalPath);
  return entries.find((entry) => entry.name === name);
};

test('readDir marks dangling symlinks as broken links', async () => {
  await fs.symlink('user@host.99999:1764670000', path.join(vaultPath, 'dir-0', '.#note-0.org'));

  const entry = await findEntry('/dir-0', '.#note-0.org');

  expect(entry).toMatchObject({ path: '/dir-0/.#note-0.org', isBrokenLink: true });
});

test('readDir marks broken symlinks that point outside the vault as broken links', async () => {
  await fs.symlink(path.join(outsidePath, 'missing.org'), path.join(vaultPath, 'dir-0', 'outside.org'));

  const entry = await findEntry('/dir-0', 'outside.org');

  expect(entry).toMatchObject({ path: '/dir-0/outside.org', isBrokenLink: true });
});

test('readDir protects symlinks that resolve outside the vault from deletion planning', async () => {
  await fs.writeFile(path.join(outsidePath, 'secret.org'), '* fake secret');
  await fs.symlink(path.join(outsidePath, 'secret.org'), path.join(vaultPath, 'dir-0', 'outside.org'));

  const entry = await findEntry('/dir-0', 'outside.org');

  expect(entry).toMatchObject({ path: '/dir-0/outside.org', isBrokenLink: true });
});

test('readDir rethrows when entries cannot be accessed', async () => {
  const directory = path.join(vaultPath, 'dir-0');
  await fs.chmod(directory, NO_EXECUTE_MODE);

  try {
    await expect(readDirNames('/dir-0')).rejects.toMatchObject({ code: 'EACCES' });
  } finally {
    await fs.chmod(directory, DEFAULT_DIRECTORY_MODE);
  }
});

test('fileInfo and readFile report only genuine absence as undefined across IPC', async () => {
  await invoke(ELECTRON_FS_CHANNELS.mountRoot, vaultPath);
  await expect(invoke(ELECTRON_FS_CHANNELS.fileInfo, '/missing/note')).resolves.toBeUndefined();
  await expect(invoke(ELECTRON_FS_CHANNELS.readFile, '/missing/note')).resolves.toBeUndefined();
  const denied = Object.assign(new Error('ENOENT in a message'), { code: 'EACCES' });
  vi.spyOn(fs, 'stat').mockRejectedValue(denied);
  vi.spyOn(fs, 'readFile').mockRejectedValue(denied);
  await expect(invoke(ELECTRON_FS_CHANNELS.fileInfo, '/note')).rejects.toBe(denied);
  await expect(invoke(ELECTRON_FS_CHANNELS.readFile, '/note')).rejects.toBe(denied);
});

test('electron fs rejects traversal and external or dangling symlinks, including parents', async () => {
  const outside = path.join(outsidePath, 'note');
  await fs.symlink(outsidePath, path.join(vaultPath, 'link'));
  await fs.symlink(outside, path.join(vaultPath, 'broken'));
  await invoke(ELECTRON_FS_CHANNELS.mountRoot, vaultPath);

  for (const name of ['/link/note', '/broken', '/../note']) {
    await expect(invoke(ELECTRON_FS_CHANNELS.fileInfo, name)).rejects.toThrow();
    await expect(invoke(ELECTRON_FS_CHANNELS.readFile, name)).rejects.toThrow();
    await expect(invoke(ELECTRON_FS_CHANNELS.writeFile, name, 'new')).rejects.toThrow();
    await expect(invoke(ELECTRON_FS_CHANNELS.rename, '/dir-0/note-0.org', name)).rejects.toThrow();
  }
  await expect(fs.stat(outside)).rejects.toMatchObject({ code: 'ENOENT' });
  expect(await fs.readFile(path.join(vaultPath, 'dir-0/note-0.org'), 'utf8')).toBe('* note');
});

test('electron fs rejects a staged rename if the vault changes during path resolution', async () => {
  const stage = path.join(vaultPath, 'note.sync-stage-test');
  const destination = path.join(outsidePath, 'note');
  await fs.writeFile(stage, 'staged');
  await fs.writeFile(destination, 'unrelated');
  await invoke(ELECTRON_FS_CHANNELS.mountRoot, vaultPath);
  const realpath = fs.realpath;
  vi.spyOn(fs, 'realpath').mockImplementationOnce(async (input) => {
    await invoke(ELECTRON_FS_CHANNELS.mountRoot, outsidePath);
    return realpath(input);
  });

  await expect(invoke(ELECTRON_FS_CHANNELS.rename, '/note.sync-stage-test', '/note')).rejects.toThrow();
  expect(await fs.readFile(stage, 'utf8')).toBe('staged');
  expect(await fs.readFile(destination, 'utf8')).toBe('unrelated');
});

test('electron fs rechecks the stage directory after creating missing parents', async () => {
  await invoke(ELECTRON_FS_CHANNELS.mountRoot, vaultPath);
  vi.spyOn(fs, 'mkdir').mockImplementationOnce(async () => {
    await fs.symlink(outsidePath, path.join(vaultPath, 'notes'), 'dir');
    return undefined;
  });

  await expect(invoke(ELECTRON_FS_CHANNELS.writeFile, '/notes/note.sync-stage-test', 'new')).rejects.toThrow();
  expect(await fs.readdir(outsidePath)).toEqual([]);
});

test('electron fs never replaces or removes a symlink target through its alias', async () => {
  const note = path.join(vaultPath, 'note');
  await fs.writeFile(note, 'old');
  await fs.symlink(note, path.join(vaultPath, 'alias'));
  await invoke(ELECTRON_FS_CHANNELS.mountRoot, vaultPath);

  await expect(invoke(ELECTRON_FS_CHANNELS.readFile, '/alias')).resolves.toBe('old');
  await expect(invoke(ELECTRON_FS_CHANNELS.rename, '/dir-0/note-0.org', '/alias')).rejects.toThrow();
  await expect(invoke(ELECTRON_FS_CHANNELS.rename, '/alias', '/next')).rejects.toThrow();
  await expect(invoke(ELECTRON_FS_CHANNELS.deleteFile, '/alias')).rejects.toThrow();
  expect(await fs.readFile(note, 'utf8')).toBe('old');
  expect(await fs.readlink(path.join(vaultPath, 'alias'))).toBe(note);
});

test('readDir shares the stat budget across concurrent listings', async () => {
  await invoke(ELECTRON_FS_CHANNELS.mountRoot, vaultPath);
  const original = fs.lstat;
  let active = 0;
  let peak = 0;
  vi.spyOn(fs, 'lstat').mockImplementation(async (file) => {
    active++;
    peak = Math.max(active, peak);
    const stat = await original(file);
    active--;
    return stat;
  });
  const listings = await Promise.all(['/dir-0', '/dir-1'].map((dir) =>
    invoke(ELECTRON_FS_CHANNELS.readDir, dir),
  ));
  listings.forEach((entries) => expect(entries).toHaveLength(FILES_PER_DIRECTORY));
  expect(peak).toBeLessThanOrEqual(16);
});

test('electron fs renameNoReplace refuses an existing destination and keeps both files', async () => {
  await invoke(ELECTRON_FS_CHANNELS.mountRoot, vaultPath);
  await fs.writeFile(path.join(vaultPath, 'dir-0/taken.org'), 'theirs');

  expect(
    await invoke(ELECTRON_FS_CHANNELS.renameNoReplace, '/dir-0/note-0.org', '/dir-0/taken.org'),
  ).toBe('exists');

  expect(await fs.readFile(path.join(vaultPath, 'dir-0/note-0.org'), 'utf8')).toBe('* note');
  expect(await fs.readFile(path.join(vaultPath, 'dir-0/taken.org'), 'utf8')).toBe('theirs');
});

test('electron fs renameNoReplace moves a file to a free destination', async () => {
  await invoke(ELECTRON_FS_CHANNELS.mountRoot, vaultPath);

  await invoke(ELECTRON_FS_CHANNELS.renameNoReplace, '/dir-0/note-0.org', '/dir-0/moved.org');

  expect(await fs.readFile(path.join(vaultPath, 'dir-0/moved.org'), 'utf8')).toBe('* note');
  await expect(fs.stat(path.join(vaultPath, 'dir-0/note-0.org'))).rejects.toMatchObject({
    code: 'ENOENT',
  });
});

const codedError = (code: string): Error => Object.assign(new Error(code), { code });

test('electron fs renameNoReplace falls back to a reservation when hard links are unsupported', async () => {
  await invoke(ELECTRON_FS_CHANNELS.mountRoot, vaultPath);
  vi.spyOn(fs, 'link').mockRejectedValueOnce(codedError('ENOTSUP'));

  await invoke(ELECTRON_FS_CHANNELS.renameNoReplace, '/dir-0/note-0.org', '/dir-0/moved.org');

  expect(await fs.readFile(path.join(vaultPath, 'dir-0/moved.org'), 'utf8')).toBe('* note');
  await expect(fs.stat(path.join(vaultPath, 'dir-0/note-0.org'))).rejects.toMatchObject({
    code: 'ENOENT',
  });
});

test('electron fs renameNoReplace fallback still refuses an existing destination', async () => {
  await invoke(ELECTRON_FS_CHANNELS.mountRoot, vaultPath);
  await fs.writeFile(path.join(vaultPath, 'dir-0/taken.org'), 'theirs');
  vi.spyOn(fs, 'link').mockRejectedValueOnce(codedError('EXDEV'));

  expect(
    await invoke(ELECTRON_FS_CHANNELS.renameNoReplace, '/dir-0/note-0.org', '/dir-0/taken.org'),
  ).toBe('exists');
  expect(await fs.readFile(path.join(vaultPath, 'dir-0/taken.org'), 'utf8')).toBe('theirs');
});

test('electron fs renameNoReplace removes the new name when the old one cannot be removed', async () => {
  await invoke(ELECTRON_FS_CHANNELS.mountRoot, vaultPath);
  vi.spyOn(fs, 'unlink').mockRejectedValueOnce(codedError('EBUSY'));

  await expect(
    invoke(ELECTRON_FS_CHANNELS.renameNoReplace, '/dir-0/note-0.org', '/dir-0/moved.org'),
  ).rejects.toMatchObject({ code: 'EBUSY' });
  expect(await fs.readFile(path.join(vaultPath, 'dir-0/note-0.org'), 'utf8')).toBe('* note');
  await expect(fs.stat(path.join(vaultPath, 'dir-0/moved.org'))).rejects.toMatchObject({
    code: 'ENOENT',
  });
});

test('electron fs renameNoReplace allows a case-only rename of the same file', async () => {
  await invoke(ELECTRON_FS_CHANNELS.mountRoot, vaultPath);
  const source = path.join(vaultPath, 'dir-0/note-0.org');
  vi.spyOn(fs, 'link').mockRejectedValueOnce(codedError('EEXIST'));
  vi.spyOn(fs, 'stat').mockImplementation(async () => ({ dev: 1, ino: 2 }) as never);
  const rename = vi.spyOn(fs, 'rename').mockResolvedValueOnce(undefined);

  await invoke(ELECTRON_FS_CHANNELS.renameNoReplace, '/dir-0/note-0.org', '/dir-0/Note-0.org');

  expect(rename).toHaveBeenCalledWith(source, path.join(vaultPath, 'dir-0/Note-0.org'));
});

test('electron fs renameNoReplace does not fall back when only the unlink fails', async () => {
  await invoke(ELECTRON_FS_CHANNELS.mountRoot, vaultPath);
  vi.spyOn(fs, 'unlink').mockRejectedValueOnce(codedError('EPERM'));
  const open = vi.spyOn(fs, 'open');

  await expect(
    invoke(ELECTRON_FS_CHANNELS.renameNoReplace, '/dir-0/note-0.org', '/dir-0/moved.org'),
  ).rejects.toMatchObject({ code: 'EPERM' });
  expect(open).not.toHaveBeenCalled();
  expect(await fs.readFile(path.join(vaultPath, 'dir-0/note-0.org'), 'utf8')).toBe('* note');
});

test('electron fs renameNoReplace reports a different file at a case-variant name as taken', async () => {
  await invoke(ELECTRON_FS_CHANNELS.mountRoot, vaultPath);
  vi.spyOn(fs, 'link').mockRejectedValueOnce(codedError('EEXIST'));
  let statCall = 0;
  vi.spyOn(fs, 'stat').mockImplementation(async () => ({ dev: 1, ino: ++statCall }) as never);
  const rename = vi.spyOn(fs, 'rename');

  expect(
    await invoke(ELECTRON_FS_CHANNELS.renameNoReplace, '/dir-0/note-0.org', '/dir-0/Note-0.org'),
  ).toBe('exists');
  expect(rename).not.toHaveBeenCalled();
});
