import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';
import { ErrorFileAlreadyExists, type OrgNoteApi } from 'orgnote-api';

const { files, fakeApi, notify } = vi.hoisted(() => ({
  files: new Map<string, Uint8Array>(),
  fakeApi: { core: {} as Record<string, unknown> },
  notify: vi.fn(),
}));

vi.mock('src/boot/api', () => ({ api: fakeApi }));
vi.mock('src/boot/report', () => ({ reporter: { reportError: vi.fn(), reportWarning: vi.fn() } }));
vi.mock('src/stores/file-guard', () => ({
  useFileGuardStore: () => ({
    isReadOnly: () => false,
    getGuard: () => null,
    getReadOnlyReason: () => undefined,
    validate: async () => [],
  }),
}));

const { useBufferStore } = await import('src/stores/buffer');
const { useEditorStore } = await import('src/stores/editor');
const { titleFileSyncExtension } = await import('./index');

const encode = (text: string): Uint8Array => new TextEncoder().encode(text);
const decode = (bytes?: Uint8Array): string => new TextDecoder().decode(bytes);
const dirOf = (path: string): string => path.slice(0, path.lastIndexOf('/')) || '/';

const fileSystem = {
  rename: async (from: string, to: string, options?: { overwrite?: boolean }) => {
    if (options?.overwrite === false && files.has(to)) throw new ErrorFileAlreadyExists(to);
    files.set(to, files.get(from) ?? new Uint8Array());
    files.delete(from);
  },
  readDir: async (dir: string) =>
    [...files.keys()]
      .filter((path) => dirOf(path) === dir)
      .map((path) => ({ path, name: path.split('/').pop() ?? '', type: 'file', size: 0, mtime: 0 })),
};

Object.assign(fakeApi.core, {
  useFileSystem: () => fileSystem,
  useBufferProviders: () => ({
    get: () => ({
      scheme: 'file',
      read: async (path: string) => files.get(path) ?? new Uint8Array(),
      write: async (path: string, content: Uint8Array) => void files.set(path, content),
    }),
  }),
  useConfig: () => ({ config: { editor: { saveDelayMs: 100, validationDelayMs: 100 } } }),
  useSync: () => ({ sync: async () => {} }),
  useFileSystemManager: () => ({ currentSession: { id: 1 } }),
  useEditor: () => useEditorStore(),
  useBuffers: () => useBufferStore(),
  usePane: () => ({ panes: {} }),
  useNotifications: () => ({ notify }),
});
Object.assign(fakeApi, {
  infrastructure: { fileRepository: { getByPath: async () => undefined, save: vi.fn() } },
});

const api = fakeApi as unknown as OrgNoteApi;

const openNote = async (path: string, text: string) => {
  files.set(path, encode(text));
  return useBufferStore().getOrCreateBuffer(`file://${path}`);
};

const commitTitle = (uri: string, title: string) =>
  useEditorStore().notifyTitleCommitted({ uri, previousTitle: 'Untitled', title });

beforeEach(async () => {
  setActivePinia(createPinia());
  files.clear();
  notify.mockReset();
  vi.useFakeTimers();
  await titleFileSyncExtension.onMounted(api);
});

afterEach(async () => {
  await titleFileSyncExtension.onUnmounted?.(api);
  vi.useRealTimers();
});

test('committing a title renames the note file and keeps the open buffer', async () => {
  const buffer = await openNote('/notes/Untitled.org', '#+TITLE: Untitled\n');
  buffer.setText('#+TITLE: Architecture\n');

  await commitTitle(buffer.uri, 'Architecture');

  expect(files.has('/notes/Untitled.org')).toBe(false);
  expect(decode(files.get('/notes/Architecture.org'))).toBe('#+TITLE: Architecture\n');
  expect(useBufferStore().getBufferByUri('file:///notes/Architecture.org')).toBe(buffer);
});

test('a second title commit renames the file again from its new path', async () => {
  const buffer = await openNote('/notes/Untitled.org', '#+TITLE: Untitled\n');

  await commitTitle(buffer.uri, 'Plan');
  await commitTitle(buffer.uri, 'Roadmap');

  expect([...files.keys()]).toEqual(['/notes/Roadmap.org']);
});

test('a title that matches another note keeps both files and warns', async () => {
  const buffer = await openNote('/notes/Untitled.org', '#+TITLE: Untitled\n');
  files.set('/notes/Plan.org', encode('other note'));

  await commitTitle(buffer.uri, 'Plan');

  expect(decode(files.get('/notes/Plan.org'))).toBe('other note');
  expect(files.has('/notes/Untitled.org')).toBe(true);
  expect(notify).toHaveBeenCalledWith(expect.objectContaining({ level: 'warning' }));
});
