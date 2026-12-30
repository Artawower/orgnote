import { ErrorFileAlreadyExists, type OrgNoteApi } from 'orgnote-api';
import { beforeEach, expect, test, vi } from 'vitest';
import { FileSystemChangedError } from 'src/infrastructure/file-systems/file-system-changed-error';
import { createNoteFile } from './create-file-completion';

const create = vi.fn();
const open = vi.fn();
const manager: { currentFs?: object; currentSession?: { id: number } } = {};

const api = {
  core: {
    useFileContent: () => ({ create }),
    useFileSystemManager: () => manager,
    useFileManager: () => ({ focusDirPath: '/notes' }),
    useCompletion: () => ({ open }),
  },
} as unknown as OrgNoteApi;

const writtenText = (): string => new TextDecoder().decode(create.mock.calls[0]?.[1]);

beforeEach(() => {
  create.mockReset().mockResolvedValue(undefined);
  open.mockReset();
  manager.currentFs = {};
  manager.currentSession = { id: 1 };
});

test('createNoteFile writes an empty file at the prompted path', async () => {
  open.mockResolvedValue('/notes/idea');

  const path = await createNoteFile(api);

  expect(path).toBe('/notes/idea.org');
  expect(create).toHaveBeenCalledWith('/notes/idea.org', expect.any(Uint8Array), {
    sessionId: 1,
  });
  expect(writtenText()).toBe('');
});

test('createNoteFile uses a supplied path without prompting', async () => {
  await createNoteFile(api, { path: '/notes/Untitled.org' });

  expect(open).not.toHaveBeenCalled();
  expect(create.mock.calls[0]?.[0]).toBe('/notes/Untitled.org');
});

test('createNoteFile writes an id and title when a title is supplied', async () => {
  await createNoteFile(api, { path: '/notes/Untitled 1.org', title: 'Untitled 1' });

  expect(writtenText()).toMatch(/^:PROPERTIES:\n:ID: .+\n:END:\n#\+TITLE: Untitled 1\n$/);
});

test('createNoteFile passes the final path and title to the renderer', async () => {
  const renderContent = vi.fn(async (path: string, title?: string) => `${title}@${path}`);

  await createNoteFile(api, { path: '/notes/a.org', title: 'Meeting', renderContent });

  expect(renderContent).toHaveBeenCalledWith('/notes/a.org', 'Meeting');
  expect(writtenText()).toBe('Meeting@/notes/a.org');
});

test('createNoteFile writes encrypted notes through encryption-aware file content', async () => {
  await createNoteFile(api, { path: '/notes/secret.org.gpg', title: 'Secret' });

  expect(create.mock.calls[0]?.[0]).toBe('/notes/secret.org.gpg');
});

test('createNoteFile returns empty path when a prompted path is taken meanwhile', async () => {
  open.mockResolvedValue('/notes/a.org');
  create.mockRejectedValue(new ErrorFileAlreadyExists('/notes/a.org'));

  expect(await createNoteFile(api)).toBe('');
});

test('createNoteFile rethrows a collision for a supplied path', async () => {
  create.mockRejectedValue(new ErrorFileAlreadyExists('/notes/a.org'));

  await expect(createNoteFile(api, { path: '/notes/a.org' })).rejects.toBeInstanceOf(
    ErrorFileAlreadyExists,
  );
});

test('createNoteFile rethrows unexpected errors such as missing encryption', async () => {
  create.mockRejectedValue(new TypeError('encryption required'));

  await expect(createNoteFile(api, { path: '/notes/a.org.gpg' })).rejects.toThrow(
    'encryption required',
  );
});

test('createNoteFile does not write into a vault switched during rendering', async () => {
  const renderContent = vi.fn(async () => {
    manager.currentSession = { id: 2 };
    return 'content';
  });

  await expect(
    createNoteFile(api, { path: '/notes/a.org', renderContent }),
  ).rejects.toBeInstanceOf(FileSystemChangedError);
  expect(create).not.toHaveBeenCalled();
});

test('createNoteFile asks the store to verify the session it started in', async () => {
  const renderContent = vi.fn(async () => 'content');

  await createNoteFile(api, { path: '/notes/a.org', renderContent });

  expect(create.mock.calls[0]?.[2]).toEqual({ sessionId: 1 });
});

test('createNoteFile returns empty path when the prompt is cancelled', async () => {
  open.mockResolvedValue(undefined);

  expect(await createNoteFile(api)).toBe('');
  expect(create).not.toHaveBeenCalled();
});
