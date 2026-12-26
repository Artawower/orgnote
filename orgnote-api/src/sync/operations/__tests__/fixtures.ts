import type {
  ConflictRecord,
  ConflictSide,
  ConflictStore,
} from '../../conflict-store';
import { vi } from 'vitest';
import {
  ErrorFileNotFound,
  type FileSystem,
} from '../../../models/file-system';
import {
  textToUint8Array as bytes,
  uint8ArrayToText,
} from '../../../utils/binary';
import { createMemorySyncState } from '../../memory-state';
import type {
  BaseContentEntry,
  BaseContentStore,
  SyncExecutor,
} from '../../types';
import { hashContent } from '../../utils/content-hash';

export { bytes };
export const SHA256_OF_ABC =
  'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad';
export const path = '/note.org';
export const configPath = '/.orgnote/config.toml';
export const hash = (text: string) => hashContent(bytes(text));
export const conflict = { status: 'conflict', serverVersion: 2 } as const;
export const notFound = () =>
  Object.assign(new Error('Not Found'), { response: { status: 404 } });

const createDisk = () => {
  let clock = 0;
  const files = new Map<string, { content: Uint8Array; mtime: number }>();
  const get = (name: string) => {
    const file = files.get(name);
    if (!file) throw new ErrorFileNotFound(name);
    return file;
  };
  const write = (name: string, data: string | Uint8Array) => {
    const content = typeof data === 'string' ? bytes(data) : data.slice();
    files.set(name, { content, mtime: ++clock });
    return { path: name, size: content.length, mtime: clock };
  };
  const save = async (text: string, expectedVersion = 1, name = path) => ({
    ...write(name, text),
    contentHash: await hash(text),
    expectedVersion,
  });
  return { files, get, write, save };
};

const createFileSystem = ({
  files,
  get,
  write,
}: ReturnType<typeof createDisk>) =>
  ({
    readFile: vi.fn(async (name: string, encoding?: string) => {
      const { content } = get(name);
      return encoding === 'binary'
        ? content.slice()
        : uint8ArrayToText(content);
    }),
    fileInfo: vi.fn(async (name: string) => {
      const file = files.get(name);
      if (!file) return undefined;
      return {
        name,
        path: name,
        type: 'file',
        mtime: file.mtime,
        size: file.content.length,
      };
    }),
    writeFile: vi.fn(async (name: string, data: string | Uint8Array) => {
      write(name, data);
    }),
    rename: vi.fn(async (from: string, to: string) => {
      files.set(to, get(from));
      files.delete(from);
    }),
    deleteFile: vi.fn(async (name: string) => {
      files.delete(name);
    }),
  }) as unknown as FileSystem;

const createBaseStore = () => {
  const entries = new Map<string, BaseContentEntry>();
  return {
    get: vi.fn<BaseContentStore['get']>(
      async (name) => entries.get(name) ?? null
    ),
    set: vi.fn<BaseContentStore['set']>(async (name, entry) => {
      entries.set(name, entry);
    }),
    remove: vi.fn<BaseContentStore['remove']>(async (name) => {
      entries.delete(name);
    }),
  };
};

export const createContext = () => {
  const disk = createDisk();
  const records = new Map<string, ConflictRecord>();
  const conflicts: ConflictStore = {
    binding: 'test',
    close: async (id) => {
      records.get(id)!.manifest.status = 'resolved';
    },
    read: async (id) => structuredClone(records.get(id)!),
    list: async () => [...records.values()].map((record) => record.manifest),
    pin: async (record) => {
      records.set(record.manifest.id, structuredClone(record));
    },
  };
  const savedSide = async (id: string, side: ConflictSide) =>
    uint8ArrayToText((await conflicts.read(id))[side]!);
  const baseStore = createBaseStore();
  const state = createMemorySyncState();
  const track = async (text = 'A', name = path) => {
    const content = bytes(text);
    const contentHash = await hashContent(content);
    const syncedAt = '2024-01-01T00:00:00Z';
    const file = {
      mtime: 1,
      size: content.length,
      version: 1,
      contentHash,
      syncedAt,
      status: 'synced',
    } as const;
    await state.setFile(name, file);
    await baseStore.set(name, {
      path: name,
      content,
      version: 1,
      contentHash,
      updatedAt: syncedAt,
    });
    return file;
  };
  const executor = {
    upload: vi.fn<SyncExecutor['upload']>(),
    fetchContent: vi.fn<SyncExecutor['fetchContent']>(),
    deleteRemote: vi.fn<SyncExecutor['deleteRemote']>(),
  };
  return {
    fs: createFileSystem(disk),
    conflicts,
    savedSide,
    save: disk.save,
    track,
    state,
    baseStore,
    executor,
    serverTime: '2024-01-02T00:00:00Z',
    deviceName: 'dev',
  };
};

export const remoteFile = async (text: string, localHash?: string) => ({
  path,
  localHash,
  contentHash: await hash(text),
  version: 2,
  deleted: false,
  updatedAt: '2024-01-02T00:00:00Z',
});
