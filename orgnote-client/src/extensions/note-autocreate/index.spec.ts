import {
  DefaultCommands,
  ErrorFileAlreadyExists,
  type CommandWrapperContext,
  type CreateNoteOptions,
  type DiskFile,
  type OrgNoteApi,
} from 'orgnote-api';
import { beforeEach, expect, test, vi } from 'vitest';
import { reporter } from 'src/boot/report';
import { focusNoteTitle } from 'src/commands/title-command';
import {
  CurrentFolderUnreadableError,
  findUntitledTitle,
  noteAutocreateExtension,
} from './index';

vi.mock('src/boot/report', () => ({ reporter: { reportWarning: vi.fn() } }));
vi.mock('src/commands/title-command', () => ({ focusNoteTitle: vi.fn() }));

type CreateNoteContext = CommandWrapperContext<CreateNoteOptions, string>;

const next = vi.fn();
const unwrap = vi.fn();
const readDir = vi.fn();
const fileManager = { path: '/projects', focusDirPath: '/' };
let wrapper: { id: string; priority?: number; handler: (c: CreateNoteContext) => unknown };

const api = {
  core: {
    useCommands: () => ({
      wrap: vi.fn((command: string, value: typeof wrapper) => {
        if (command === DefaultCommands.CREATE_NOTE) wrapper = value;
        return unwrap;
      }),
    }),
    useFileManager: () => fileManager,
    useFileSystem: () => ({ readDir }),
  },
} as unknown as OrgNoteApi;

const file = (name: string): DiskFile =>
  ({ name, path: `/projects/${name}`, type: 'file', size: 0 }) as DiskFile;

const run = (data: CreateNoteOptions = {}) =>
  wrapper.handler({
    api,
    command: {} as CreateNoteContext['command'],
    params: { meta: {}, data },
    next,
  });

beforeEach(async () => {
  next.mockReset();
  unwrap.mockReset();
  vi.mocked(focusNoteTitle).mockReset();
  readDir.mockReset().mockResolvedValue([]);
  vi.mocked(reporter.reportWarning).mockReset();
  fileManager.path = '/projects';
  await noteAutocreateExtension.onMounted?.(api);
});

test('findUntitledTitle returns Untitled for an empty folder', () => {
  expect(findUntitledTitle([])).toBe('Untitled');
});

test('findUntitledTitle returns the first free number', () => {
  expect(findUntitledTitle(['Untitled.org', 'Untitled 2.org'])).toBe('Untitled 1');
});

test('findUntitledTitle treats names case-insensitively', () => {
  expect(findUntitledTitle(['untitled.org'])).toBe('Untitled 1');
});

test('findUntitledTitle ignores non-org files', () => {
  expect(findUntitledTitle(['Untitled.md'])).toBe('Untitled');
});

test('noteAutocreateExtension wraps CREATE_NOTE above org templates', () => {
  expect(wrapper.priority).toBeGreaterThan(100);
});

test('noteAutocreateExtension supplies an untitled path in the current folder', async () => {
  readDir.mockResolvedValue([file('Untitled.org')]);

  await run();

  expect(readDir).toHaveBeenCalledWith('/projects');
  expect(next).toHaveBeenCalledWith(
    expect.objectContaining({
      data: { path: '/projects/Untitled 1.org', title: 'Untitled 1' },
    }),
  );
});

test('noteAutocreateExtension focuses the title of the created note', async () => {
  next.mockResolvedValue('/projects/Untitled.org');

  await run();

  expect(focusNoteTitle).toHaveBeenCalledWith(api, '/projects/Untitled.org');
});

test('noteAutocreateExtension does not focus anything when creation is cancelled', async () => {
  next.mockResolvedValue(undefined);

  await run();

  expect(focusNoteTitle).not.toHaveBeenCalled();
});

test('noteAutocreateExtension keeps a path supplied by the caller', async () => {
  await run({ path: '/daily/today.org' });

  expect(next).toHaveBeenCalledWith();
  expect(readDir).not.toHaveBeenCalled();
});

test('noteAutocreateExtension keeps other options such as renderContent', async () => {
  const renderContent = vi.fn();

  await run({ renderContent });

  expect(next).toHaveBeenCalledWith(
    expect.objectContaining({ data: expect.objectContaining({ renderContent }) }),
  );
});

test('noteAutocreateExtension falls back to the prompt when the folder cannot be read', async () => {
  readDir.mockRejectedValue(new TypeError('EACCES: /Users/someone/vault/projects'));

  await run();

  expect(next).toHaveBeenCalledWith();
  const reported = vi.mocked(reporter.reportWarning).mock.calls[0]?.[0];
  expect(reported).toBeInstanceOf(CurrentFolderUnreadableError);
  expect(String((reported as Error).message)).not.toContain('/Users');
  expect((reported as Error).cause).toBeUndefined();
});

test('noteAutocreateExtension creates notes in a folder whose name contains a dot', async () => {
  fileManager.path = '/projects/v1.2';

  await run();

  expect(readDir).toHaveBeenCalledWith('/projects/v1.2');
  expect(next).toHaveBeenCalledWith(
    expect.objectContaining({ data: expect.objectContaining({ path: '/projects/v1.2/Untitled.org' }) }),
  );
});

test('noteAutocreateExtension uses the vault root when no folder is open', async () => {
  fileManager.path = '';

  await run();

  expect(readDir).toHaveBeenCalledWith('/');
});

test('noteAutocreateExtension retries with the next free name after a collision', async () => {
  readDir.mockResolvedValueOnce([]).mockResolvedValueOnce([file('Untitled.org')]);
  next
    .mockRejectedValueOnce(new ErrorFileAlreadyExists('/projects/Untitled.org'))
    .mockResolvedValueOnce('/projects/Untitled 1.org');

  const created = await run();

  expect(created).toBe('/projects/Untitled 1.org');
  expect(next).toHaveBeenLastCalledWith(
    expect.objectContaining({ data: expect.objectContaining({ path: '/projects/Untitled 1.org' }) }),
  );
});

test('noteAutocreateExtension retries in the folder it started in', async () => {
  next
    .mockImplementationOnce(async () => {
      fileManager.path = '/elsewhere';
      throw new ErrorFileAlreadyExists('/projects/Untitled.org');
    })
    .mockResolvedValueOnce('/projects/Untitled 1.org');
  readDir.mockResolvedValueOnce([]).mockResolvedValueOnce([file('Untitled.org')]);

  await run();

  expect(readDir).not.toHaveBeenCalledWith('/elsewhere');
  expect(next).toHaveBeenLastCalledWith(
    expect.objectContaining({ data: expect.objectContaining({ path: '/projects/Untitled 1.org' }) }),
  );
});

test('noteAutocreateExtension does not retry a collision on another path', async () => {
  next.mockRejectedValue(new ErrorFileAlreadyExists('/templates/other.org'));

  await expect(run()).rejects.toBeInstanceOf(ErrorFileAlreadyExists);
  expect(next).toHaveBeenCalledOnce();
});

test('noteAutocreateExtension stops retrying after repeated collisions', async () => {
  next.mockRejectedValue(new ErrorFileAlreadyExists('/projects/Untitled.org'));

  await expect(run()).rejects.toBeInstanceOf(ErrorFileAlreadyExists);
  expect(next).toHaveBeenCalledTimes(3);
});

test('noteAutocreateExtension does not retry other errors', async () => {
  next.mockRejectedValue(new TypeError('disk full'));

  await expect(run()).rejects.toThrow('disk full');
  expect(next).toHaveBeenCalledOnce();
});

test('noteAutocreateExtension removes its wrapper on unmount', async () => {
  await noteAutocreateExtension.onUnmounted?.(api);

  expect(unwrap).toHaveBeenCalled();
});
