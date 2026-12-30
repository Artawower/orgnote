import {
  DefaultCommands,
  type Command,
  type CommandWrapperContext,
  type CreateNoteOptions,
  type OrgNoteApi,
} from 'orgnote-api';
import { beforeEach, expect, test, vi } from 'vitest';
import { orgTemplatesExtension } from './index';

type CreateNoteContext = CommandWrapperContext<CreateNoteOptions, string>;

const TEMPLATE = ':PROPERTIES:\n:ID: {{uuid()}}\n:END:\n#+TITLE: {{title}}\n';
const TEMPLATE_PATH = '/.orgnote/templates/default.org.tmpl';

const writeFile = vi.fn();
const readFile = vi.fn();
const execute = vi.fn();
const next = vi.fn();
const registeredCommands: Command[] = [];
let createNoteWrapper: (context: CreateNoteContext) => Promise<string | undefined>;

const api = {
  core: {
    useCommands: () => ({
      add: vi.fn((...commands: Command[]) => registeredCommands.push(...commands)),
      execute,
      remove: vi.fn(),
      wrap: vi.fn(
        (command: string, wrapper: { handler: typeof createNoteWrapper }) => {
          if (command === DefaultCommands.CREATE_NOTE) createNoteWrapper = wrapper.handler;
          return vi.fn();
        },
      ),
    }),
    useExtensions: () => ({
      getExtensionConfig: () => ({ value: { defaultTemplatePath: TEMPLATE_PATH } }),
      setExtensionConfig: vi.fn(),
    }),
    useFileManager: () => ({ path: '/', focusDirPath: '/notes' }),
    useCompletion: () => ({
      open: vi.fn().mockResolvedValue({ name: 'default', path: TEMPLATE_PATH }),
    }),
    useNotifications: () => ({ notify: vi.fn() }),
    useFileSystem: () => ({
      createDir: vi.fn(),
      fileInfo: vi.fn(async (path: string) => ({
        path,
        type: path === TEMPLATE_PATH ? 'file' : 'directory',
      })),
      readDir: vi.fn().mockResolvedValue([
        { name: 'default.org.tmpl', path: TEMPLATE_PATH, type: 'file' },
      ]),
      readFile,
      writeFile,
    }),
  },
} as unknown as OrgNoteApi;

const wrap = (data: CreateNoteOptions = {}): Promise<string | undefined> =>
  createNoteWrapper({
    api,
    command: {} as CreateNoteContext['command'],
    params: { meta: {}, data },
    next,
  });

const renderedWith = async (path: string): Promise<string> => {
  const params = next.mock.calls[0]?.[0] as { data: CreateNoteOptions };
  const render = params.data.renderContent;
  if (!render) throw new TypeError('Expected renderContent');
  return render(path);
};

beforeEach(async () => {
  writeFile.mockReset();
  readFile.mockReset().mockResolvedValue(TEMPLATE);
  execute.mockReset();
  next.mockReset();
  registeredCommands.length = 0;
  await orgTemplatesExtension.onMounted?.(api);
  readFile.mockClear();
});

test('orgTemplatesExtension adds a template renderer and delegates file creation', async () => {
  await wrap({ path: '/notes/Untitled 2.org' });

  expect(next).toHaveBeenCalledWith(
    expect.objectContaining({
      data: expect.objectContaining({ path: '/notes/Untitled 2.org' }),
    }),
  );
  expect(writeFile).not.toHaveBeenCalled();
});

test('orgTemplatesExtension renders the title from the final path', async () => {
  await wrap();

  const content = await renderedWith('/notes/Untitled 2.org');

  expect(content).toContain(':PROPERTIES:');
  expect(content).toContain('#+TITLE: Untitled 2');
});

test('orgTemplatesExtension renders empty content for non-org files', async () => {
  await wrap();

  expect(await renderedWith('/drawings/new.excalidraw')).toBe('');
});

test('orgTemplatesExtension keeps a renderer supplied by the caller', async () => {
  const renderContent = vi.fn();

  await wrap({ renderContent });

  expect(next).toHaveBeenCalledWith();
  expect(readFile).not.toHaveBeenCalled();
});

test('orgTemplatesExtension falls back to plain creation when the template is unreadable', async () => {
  readFile.mockRejectedValue(new TypeError('unreadable'));

  await wrap();

  expect(next).toHaveBeenCalledWith();
});

const runCreateNoteFromTemplate = async (): Promise<CreateNoteOptions> => {
  const command = registeredCommands.find((c) => c.command === 'create-note-from-template');
  if (!command) throw new TypeError('Expected create-note-from-template command');
  await command.handler(api, { meta: command });
  return execute.mock.calls[0]?.[1] as CreateNoteOptions;
};

test('create note from template runs CREATE_NOTE with the selected template', async () => {
  const options = await runCreateNoteFromTemplate();

  expect(execute).toHaveBeenCalledWith(DefaultCommands.CREATE_NOTE, options);
  expect(await options.renderContent?.('/notes/Plan.org')).toContain('#+TITLE: Plan');
  expect(writeFile).not.toHaveBeenCalled();
});

test('create note from template renders the selected template for non-org files', async () => {
  const options = await runCreateNoteFromTemplate();

  expect(await options.renderContent?.('/notes/plan.txt')).toContain('#+TITLE: Plan');
});

test('orgTemplatesExtension uses a title supplied by the caller', async () => {
  await wrap({ path: '/notes/2026-12-30.org', title: 'Architecture meeting' });

  const params = next.mock.calls[0]?.[0] as { data: CreateNoteOptions };
  const content = await params.data.renderContent?.('/notes/2026-12-30.org', 'Architecture meeting');

  expect(content).toContain('#+TITLE: Architecture meeting');
});
