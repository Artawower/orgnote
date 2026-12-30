import {
  ErrorBufferNotSaved,
  ErrorBufferRenameRejected,
  ErrorFileAlreadyExists,
  I18N,
  type Buffer,
  type DiskFile,
  type OrgNoteApi,
  type TitleCommitCallback,
} from 'orgnote-api';
import { beforeEach, expect, test, vi } from 'vitest';
import { reporter } from 'src/boot/report';
import { titleFileSyncExtension } from './index';

vi.mock('src/boot/report', () => ({ reporter: { reportError: vi.fn() } }));

const renameFile = vi.fn();
const notify = vi.fn();
const readDir = vi.fn();
const unsubscribe = vi.fn();
const openBuffers: Buffer[] = [];
let onTitleCommitted: TitleCommitCallback = () => undefined;

const api = {
  core: {
    useEditor: () => ({
      afterTitleCommitted: (callback: TitleCommitCallback) => {
        onTitleCommitted = callback;
        return unsubscribe;
      },
    }),
    useBuffers: () => ({
      renameFile,
      allBuffers: openBuffers,
      getBufferByUri: (uri: string) => openBuffers.find((buffer) => buffer.uri === uri),
      getFileBuffers: (path: string) => openBuffers.filter((buffer) => buffer.path === path),
    }),
    useFileSystem: () => ({ readDir }),
    useFileSystemManager: () => ({ currentSession: { id: 3 } }),
    useNotifications: () => ({ notify }),
  },
} as unknown as OrgNoteApi;

const openBuffer = (path: string, overrides: Partial<Buffer> = {}): Buffer => {
  const buffer = { uri: `file://${path}`, scheme: 'file', path, ...overrides } as Buffer;
  openBuffers.push(buffer);
  return buffer;
};

const file = (name: string): DiskFile => ({
  name,
  path: `/notes/${name}`,
  type: 'file',
  size: 0,
  mtime: 0,
});

const commit = (uri: string, title: string) =>
  onTitleCommitted({ uri, previousTitle: 'Untitled', title });

beforeEach(async () => {
  openBuffers.length = 0;
  renameFile
    .mockReset()
    .mockImplementation(
      async (_from: string, to: string, options: { beforeMove?: () => Promise<boolean> }) => {
        if (options.beforeMove && !(await options.beforeMove())) {
          throw new ErrorBufferRenameRejected('superseded');
        }
        const buffer = openBuffers[0];
        if (buffer) buffer.path = to;
      },
    );
  notify.mockReset();
  readDir.mockReset().mockResolvedValue([]);
  vi.mocked(reporter.reportError).mockReset();
  await titleFileSyncExtension.onMounted(api);
});

test('titleFileSyncExtension renames the note file to its committed title', async () => {
  openBuffer('/notes/Untitled.org');

  await commit('file:///notes/Untitled.org', 'Architecture');

  expect(renameFile).toHaveBeenCalledWith('/notes/Untitled.org', '/notes/Architecture.org', {
    expectedBuffer: openBuffers[0],
    sessionId: 3,
    beforeMove: expect.any(Function),
  });
});

test('titleFileSyncExtension ignores titles committed in non-file buffers', async () => {
  openBuffer('/notes/a.org', { uri: 'remote:///notes/a.org', scheme: 'remote' });

  await commit('remote:///notes/a.org', 'Plan');

  expect(renameFile).not.toHaveBeenCalled();
});

test('titleFileSyncExtension ignores read-only notes', async () => {
  openBuffer('/notes/a.org', { guard: { readonly: true } });

  await commit('file:///notes/a.org', 'Plan');

  expect(renameFile).not.toHaveBeenCalled();
});

test('titleFileSyncExtension skips a title that already matches the file name', async () => {
  openBuffer('/notes/Plan.org');

  await commit('file:///notes/Plan.org', 'Plan');

  expect(renameFile).not.toHaveBeenCalled();
  expect(notify).not.toHaveBeenCalled();
});

test('titleFileSyncExtension keeps the file name when a sibling differs only in case', async () => {
  openBuffer('/notes/Untitled.org');
  readDir.mockResolvedValue([file('Untitled.org'), file('plan.org')]);

  await commit('file:///notes/Untitled.org', 'Plan');

  expect(renameFile).not.toHaveBeenCalled();
  expect(notify).toHaveBeenCalledWith(expect.objectContaining({ level: 'warning' }));
});

test('titleFileSyncExtension keeps the file name when another open note uses the target', async () => {
  openBuffer('/notes/Untitled.org');
  openBuffer('/notes/Plan.org');

  await commit('file:///notes/Untitled.org', 'Plan');

  expect(renameFile).not.toHaveBeenCalled();
});

test('titleFileSyncExtension tells the user when the rename finds the name taken', async () => {
  openBuffer('/notes/Untitled.org');
  renameFile.mockRejectedValue(new ErrorFileAlreadyExists('/notes/Plan.org'));

  await commit('file:///notes/Untitled.org', 'Plan');

  expect(notify).toHaveBeenCalledWith({ message: I18N.TITLE_SYNC_NAME_TAKEN, level: 'warning' });
});

test('titleFileSyncExtension tells the user when unsaved edits block the rename', async () => {
  openBuffer('/notes/Untitled.org');
  renameFile.mockRejectedValue(new ErrorBufferNotSaved());

  await commit('file:///notes/Untitled.org', 'Plan');

  expect(notify).toHaveBeenCalledWith(expect.objectContaining({ level: 'warning' }));
});

test('titleFileSyncExtension reports unexpected rename errors', async () => {
  openBuffer('/notes/Untitled.org');
  const failure = new TypeError('disk gone');
  renameFile.mockRejectedValue(failure);

  await commit('file:///notes/Untitled.org', 'Plan');

  expect(reporter.reportError).toHaveBeenCalledWith(failure);
});

test('titleFileSyncExtension keeps letter case and says so', async () => {
  openBuffer('/notes/plan.org');

  await commit('file:///notes/plan.org', 'Plan');

  expect(renameFile).not.toHaveBeenCalled();
  expect(notify).toHaveBeenCalledWith(expect.objectContaining({ level: 'info' }));
});

test('titleFileSyncExtension applies only the latest of rapid title commits', async () => {
  openBuffer('/notes/Untitled.org');

  await Promise.all([
    commit('file:///notes/Untitled.org', 'Pla'),
    commit('file:///notes/Untitled.org', 'Plan'),
  ]);

  expect(renameFile).toHaveBeenCalledOnce();
  expect(renameFile).toHaveBeenCalledWith('/notes/Untitled.org', '/notes/Plan.org', expect.anything());
});

test('titleFileSyncExtension renames from the current path after an earlier rename', async () => {
  openBuffer('/notes/Untitled.org');

  await commit('file:///notes/Untitled.org', 'Plan');
  await commit('file:///notes/Untitled.org', 'Roadmap');

  expect(renameFile).toHaveBeenLastCalledWith(
    '/notes/Plan.org',
    '/notes/Roadmap.org',
    expect.anything(),
  );
});

test('titleFileSyncExtension stops listening when unmounted', async () => {
  await titleFileSyncExtension.onUnmounted?.(api);

  expect(unsubscribe).toHaveBeenCalled();
});

test('titleFileSyncExtension does not rename when the folder cannot be checked', async () => {
  openBuffer('/notes/Untitled.org');
  readDir.mockRejectedValue(new TypeError('denied'));

  await commit('file:///notes/Untitled.org', 'Plan');

  expect(renameFile).not.toHaveBeenCalled();
  expect(notify).toHaveBeenCalledWith({
    message: I18N.TITLE_SYNC_FOLDER_UNREADABLE,
    level: 'warning',
  });
});

const movingAfterRelease = () => {
  let releaseMove!: () => void;
  const started = new Promise<void>((resolve) => {
    renameFile.mockImplementationOnce(
      async (_from: string, to: string, options: { beforeMove: () => Promise<boolean> }) => {
        resolve();
        await new Promise<void>((release) => (releaseMove = release));
        if (!(await options.beforeMove())) throw new ErrorBufferRenameRejected('superseded');
        const buffer = openBuffers[0];
        if (buffer) buffer.path = to;
      },
    );
  });
  return { started, release: () => releaseMove() };
};

test('titleFileSyncExtension moves a started rename when nothing newer arrives', async () => {
  openBuffer('/notes/Untitled.org');
  const move = movingAfterRelease();

  const pending = commit('file:///notes/Untitled.org', 'Plan');
  await move.started;
  move.release();
  await pending;

  expect(openBuffers[0]?.path).toBe('/notes/Plan.org');
});

test('titleFileSyncExtension cancels a started rename when a newer title arrives', async () => {
  openBuffer('/notes/Untitled.org');
  const move = movingAfterRelease();

  const first = commit('file:///notes/Untitled.org', 'Intermediate');
  await move.started;
  const second = commit('file:///notes/Untitled.org', '');
  move.release();
  await Promise.all([first, second]);

  expect(openBuffers[0]?.path).toBe('/notes/Untitled.org');
  expect(reporter.reportError).not.toHaveBeenCalled();
});

test('titleFileSyncExtension cancels pending work when unmounted', async () => {
  openBuffer('/notes/Untitled.org');
  const move = movingAfterRelease();

  const pending = commit('file:///notes/Untitled.org', 'Plan');
  await move.started;
  await titleFileSyncExtension.onUnmounted?.(api);
  move.release();
  await pending;

  expect(openBuffers[0]?.path).toBe('/notes/Untitled.org');
});

test('titleFileSyncExtension warns when the name gets taken right before the move', async () => {
  openBuffer('/notes/Untitled.org');
  readDir.mockResolvedValueOnce([]).mockResolvedValueOnce([file('plan.org')]);

  await commit('file:///notes/Untitled.org', 'Plan');

  expect(openBuffers[0]?.path).toBe('/notes/Untitled.org');
  expect(notify).toHaveBeenCalledWith({ message: I18N.TITLE_SYNC_NAME_TAKEN, level: 'warning' });
});

test('titleFileSyncExtension explains a rename the store rejected', async () => {
  openBuffer('/notes/Untitled.org');
  renameFile.mockRejectedValue(new ErrorBufferRenameRejected('buffer-busy'));

  await commit('file:///notes/Untitled.org', 'Plan');

  expect(notify).toHaveBeenCalledWith({ message: I18N.TITLE_SYNC_REJECTED, level: 'warning' });
});
