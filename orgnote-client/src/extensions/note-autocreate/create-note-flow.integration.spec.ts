import 'fake-indexeddb/auto';
import { DefaultCommands, ErrorFileAlreadyExists, type DiskFile } from 'orgnote-api';
import { createPinia, setActivePinia } from 'pinia';
import { beforeEach, expect, test, vi } from 'vitest';

const TEMPLATE_ROOT = '/.orgnote/templates';
const TEMPLATE_PATH = `${TEMPLATE_ROOT}/default.org.tmpl`;
const TEMPLATE = 'TEMPLATE\n#+TITLE: {{title}}\n';

const { files, open, fakeApi } = vi.hoisted(() => {
  const files = new Map<string, string>();
  const open = vi.fn();
  const fakeApi = { core: {} as Record<string, unknown> };
  return { files, open, fakeApi };
});

vi.mock('src/boot/api', () => ({ api: fakeApi }));
vi.mock('src/boot/report', () => ({
  reporter: { reportError: vi.fn(), reportWarning: vi.fn() },
}));
vi.mock('src/commands/title-command', () => ({ focusNoteTitle: vi.fn() }));

const { useCommandsStore } = await import('src/stores/command');
const { getFileManagerCommands } = await import('src/commands/file-manager');
const { noteAutocreateExtension } = await import('./index');
const { orgTemplatesExtension } = await import('../org-templates/index');

const toDiskFile = (path: string): DiskFile => ({
  path,
  name: path.split('/').pop() ?? '',
  type: path === TEMPLATE_ROOT ? 'directory' : 'file',
  size: 0,
  mtime: 0,
});

const delay = (): Promise<void> => new Promise((resolve) => setTimeout(resolve));

const createFile = async (path: string, content: string): Promise<void> => {
  if (files.has(path)) throw new ErrorFileAlreadyExists(path);
  await delay();
  if (files.has(path)) throw new ErrorFileAlreadyExists(path);
  files.set(path, content);
};

const fileSystem = {
  createFile,
  readDir: async (dir: string) =>
    [...files.keys()].filter((path) => path.startsWith(`${dir}/`)).map(toDiskFile),
  fileInfo: async (path: string) =>
    path === TEMPLATE_ROOT || files.has(path) ? toDiskFile(path) : undefined,
  readFile: async (path: string) => files.get(path),
  writeFile: async (path: string, content: string) => void files.set(path, content),
  mkdir: vi.fn(),
};

Object.assign(fakeApi.core, {
  useCommands: () => useCommandsStore(),
  useFileManager: () => ({ path: '/notes', focusDirPath: '/notes' }),
  useFileSystem: () => fileSystem,
  useFileContent: () => ({
    create: (path: string, bytes: Uint8Array) => createFile(path, new TextDecoder().decode(bytes)),
  }),
  useFileSystemManager: () => ({ currentFs: fileSystem, currentSession: { id: 1 } }),
  useExtensions: () => ({
    getExtensionConfig: () => ({ value: { defaultTemplatePath: TEMPLATE_PATH } }),
    setExtensionConfig: vi.fn(),
  }),
  useCompletion: () => ({ open }),
  useNotifications: () => ({ notify: vi.fn() }),
});

type FlowExtension = typeof noteAutocreateExtension;

const setup = async (extensions: FlowExtension[]): Promise<void> => {
  const commands = useCommandsStore();
  commands.add(...getFileManagerCommands());
  await Promise.all(extensions.map((extension) => extension.onMounted(fakeApi as never)));
};

const createNote = (): Promise<string | undefined> =>
  useCommandsStore().execute<unknown, string>(DefaultCommands.CREATE_NOTE, {});

beforeEach(() => {
  setActivePinia(createPinia());
  process.env.CLIENT = 'true';
  files.clear();
  files.set(TEMPLATE_PATH, TEMPLATE);
  open.mockReset().mockResolvedValue('/notes/idea');
});

test('create note with autocreate and templates creates an untitled note from the template', async () => {
  await setup([noteAutocreateExtension, orgTemplatesExtension]);

  expect(await createNote()).toBe('/notes/Untitled.org');
  expect(files.get('/notes/Untitled.org')).toBe('TEMPLATE\n#+TITLE: Untitled\n');
  expect(open).not.toHaveBeenCalled();
});

test('create note with autocreate only writes an id and title', async () => {
  await setup([noteAutocreateExtension]);

  expect(await createNote()).toBe('/notes/Untitled.org');
  expect(files.get('/notes/Untitled.org')).toMatch(
    /^:PROPERTIES:\n:ID: .+\n:END:\n#\+TITLE: Untitled\n$/,
  );
});

test('create note with templates only asks for a file name and renders the template', async () => {
  await setup([orgTemplatesExtension]);

  expect(await createNote()).toBe('/notes/idea.org');
  expect(files.get('/notes/idea.org')).toBe('TEMPLATE\n#+TITLE: Idea\n');
});

test('create note without extensions asks for a file name and writes an empty file', async () => {
  await setup([]);

  expect(await createNote()).toBe('/notes/idea.org');
  expect(files.get('/notes/idea.org')).toBe('');
});

test('create note run twice at once creates two distinct untitled notes', async () => {
  await setup([noteAutocreateExtension, orgTemplatesExtension]);

  const created = await Promise.all([createNote(), createNote()]);

  expect(new Set(created)).toEqual(new Set(['/notes/Untitled.org', '/notes/Untitled 1.org']));
  expect(files.get('/notes/Untitled 1.org')).toBe('TEMPLATE\n#+TITLE: Untitled 1\n');
});

test('create note keeps an existing untitled note untouched', async () => {
  files.set('/notes/Untitled.org', 'mine');
  await setup([noteAutocreateExtension]);

  expect(await createNote()).toBe('/notes/Untitled 1.org');
  expect(files.get('/notes/Untitled.org')).toBe('mine');
});
