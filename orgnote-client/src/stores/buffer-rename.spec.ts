import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';
import {
  ErrorBufferNotSaved,
  ErrorFileAlreadyExists,
  RouteNames,
} from 'orgnote-api';
import { useBufferStore } from './buffer';

const { files, sync, writeFailure, tabs, editor, readOnlyPaths, renameCalls } = vi.hoisted(() => ({
  files: new Map<string, Uint8Array>(),
  readOnlyPaths: new Set<string>(),
  renameCalls: [] as unknown[][],
  sync: vi.fn(async () => {}),
  writeFailure: { error: undefined as Error | undefined },
  tabs: [] as FakeTab[],
  editor: {
    activeContext: undefined as { filePath?: string } | undefined,
    updateActiveContext: vi.fn(),
  },
}));

interface FakeRoute {
  name: string;
  params: Record<string, string>;
  query: Record<string, string>;
  hash: string;
}

interface FakeTab {
  id: string;
  router: {
    currentRoute: { value: FakeRoute };
    replace: ReturnType<typeof vi.fn>;
    resolve: (location: FakeRoute) => { fullPath: string };
  };
}

const absolute = (path: string): string => (path.startsWith('/') ? path : `/${path}`);

vi.mock('src/boot/api', () => ({
  api: {
    core: {
      useFileSystem: () => ({
        rename: vi.fn(async (from: string, to: string, options?: { overwrite?: boolean }) => {
          renameCalls.push([from, to, options]);
          if (options?.overwrite === false && files.has(to)) throw new ErrorFileAlreadyExists(to);
          files.set(to, files.get(from) ?? new Uint8Array());
          files.delete(from);
        }),
      }),
      useBufferProviders: () => ({
        get: () => ({
          scheme: 'file',
          read: async (path: string) => files.get(absolute(path)) ?? new Uint8Array(),
          write: async (path: string, content: Uint8Array) => {
            if (writeFailure.error) throw writeFailure.error;
            files.set(absolute(path), content);
          },
        }),
      }),
      useConfig: () => ({ config: { editor: { saveDelayMs: 100, validationDelayMs: 100 } } }),
      useSync: () => ({ sync }),
      useFileSystemManager: () => ({ currentSession: { id: 7 } }),
      useEditor: () => editor,
      usePane: () => ({
        panes: { main: { value: { tabs: { value: Object.fromEntries(tabs.map((t) => [t.id, t])) } } } },
      }),
    },
    infrastructure: { fileRepository: { getByPath: vi.fn(async () => undefined), save: vi.fn() } },
  },
}));

vi.mock('src/boot/report', () => ({ reporter: { reportError: vi.fn(), reportWarning: vi.fn() } }));

vi.mock('./file-guard', () => ({
  useFileGuardStore: () => ({
    isReadOnly: (path: string) => readOnlyPaths.has(path),
    getGuard: () => null,
    getReadOnlyReason: () => undefined,
    validate: async () => [],
  }),
}));

const encode = (text: string): Uint8Array => new TextEncoder().encode(text);
const decode = (bytes?: Uint8Array): string => new TextDecoder().decode(bytes);

const fakeTab = (id: string, path: string): FakeTab => {
  const currentRoute = {
    value: { name: RouteNames.File, params: { tabId: id, path }, query: {}, hash: '' } as FakeRoute,
  };
  return {
    id,
    router: {
      currentRoute,
      resolve: (location: FakeRoute) => ({ fullPath: `/${id}/file/${location.params.path}` }),
      replace: vi.fn(async (location: FakeRoute) => {
        currentRoute.value = location;
      }),
    },
  };
};

const openNote = async (path: string, text: string) => {
  files.set(absolute(path), encode(text));
  return useBufferStore().getOrCreateBuffer(`file://${path}`);
};

beforeEach(() => {
  setActivePinia(createPinia());
  files.clear();
  readOnlyPaths.clear();
  renameCalls.length = 0;
  tabs.length = 0;
  writeFailure.error = undefined;
  editor.activeContext = undefined;
  editor.updateActiveContext.mockReset();
  sync.mockClear();
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

test('renameFile saves pending edits and moves the open buffer to the new path', async () => {
  const buffer = await openNote('/notes/Untitled.org', '#+TITLE: Untitled\n');
  buffer.setText('#+TITLE: Plan\n');

  await useBufferStore().renameFile('/notes/Untitled.org', '/notes/Plan.org');

  expect(files.has('/notes/Untitled.org')).toBe(false);
  expect(decode(files.get('/notes/Plan.org'))).toBe('#+TITLE: Plan\n');
  expect(useBufferStore().getBufferByUri('file:///notes/Plan.org')).toBe(buffer);
  expect(buffer.path).toBe('/notes/Plan.org');
  expect(buffer.uri).toBe('file:///notes/Plan.org');
});

test('renameFile flushes sync for the old path after saving edits', async () => {
  const buffer = await openNote('/notes/a.org', 'old');
  buffer.setText('new');

  await useBufferStore().renameFile('/notes/a.org', '/notes/b.org');

  expect(sync).toHaveBeenCalledWith(['/notes/a.org']);
});

test('renameFile does not flush sync when there was nothing to save', async () => {
  await openNote('/notes/a.org', 'same');

  await useBufferStore().renameFile('/notes/a.org', '/notes/b.org');

  expect(sync).not.toHaveBeenCalledWith(['/notes/a.org']);
});

test('renameFile keeps the relative path form of the buffer', async () => {
  const buffer = await openNote('notes/a.org', 'text');

  await useBufferStore().renameFile('/notes/a.org', '/notes/b.org');

  expect(buffer.path).toBe('notes/b.org');
  expect(useBufferStore().getBufferByUri('file://notes/b.org')).toBe(buffer);
});

test('renameFile points every tab showing the file at the new path', async () => {
  await openNote('/notes/a.org', 'text');
  tabs.push(fakeTab('t1', '/notes/a.org'), fakeTab('t2', '/notes/a.org'), fakeTab('t3', '/notes/c.org'));

  await useBufferStore().renameFile('/notes/a.org', '/notes/b.org');

  expect(tabs[0]?.router.currentRoute.value.params.path).toBe('/notes/b.org');
  expect(tabs[1]?.router.currentRoute.value.params.path).toBe('/notes/b.org');
  expect(tabs[2]?.router.replace).not.toHaveBeenCalled();
});

test('renameFile updates the active editor path', async () => {
  await openNote('/notes/a.org', 'text');
  editor.activeContext = { filePath: '/notes/a.org' };

  await useBufferStore().renameFile('/notes/a.org', '/notes/b.org');

  expect(editor.updateActiveContext).toHaveBeenCalledWith({ filePath: '/notes/b.org' });
});

test('renameFile saves later edits to the new path, never recreating the old one', async () => {
  const buffer = await openNote('/notes/a.org', 'one');

  await useBufferStore().renameFile('/notes/a.org', '/notes/b.org');
  buffer.setText('two');
  await vi.advanceTimersByTimeAsync(200);

  expect(decode(files.get('/notes/b.org'))).toBe('two');
  expect(files.has('/notes/a.org')).toBe(false);
});

test('renameFile keeps the buffer and the existing destination when the name is taken', async () => {
  const buffer = await openNote('/notes/a.org', 'mine');
  files.set('/notes/b.org', encode('theirs'));

  await expect(useBufferStore().renameFile('/notes/a.org', '/notes/b.org')).rejects.toBeInstanceOf(
    ErrorFileAlreadyExists,
  );

  expect(decode(files.get('/notes/b.org'))).toBe('theirs');
  expect(useBufferStore().getBufferByUri('file:///notes/a.org')).toBe(buffer);
  buffer.setText('edited');
  await vi.advanceTimersByTimeAsync(200);
  expect(decode(files.get('/notes/a.org'))).toBe('edited');
});

test('renameFile does not move a file whose edits could not be saved', async () => {
  const buffer = await openNote('/notes/a.org', 'old');
  buffer.setText('new');
  writeFailure.error = new TypeError('disk full');

  await expect(useBufferStore().renameFile('/notes/a.org', '/notes/b.org')).rejects.toBeInstanceOf(
    ErrorBufferNotSaved,
  );

  expect(files.has('/notes/a.org')).toBe(true);
  expect(files.has('/notes/b.org')).toBe(false);
  expect(buffer.path).toBe('/notes/a.org');
});

test('renameFile renames a file that is not open', async () => {
  files.set('/notes/a.org', encode('closed'));

  await useBufferStore().renameFile('/notes/a.org', '/notes/b.org');

  expect(decode(files.get('/notes/b.org'))).toBe('closed');
  expect(files.has('/notes/a.org')).toBe(false);
});

test('renameFile does nothing when the path does not change', async () => {
  const buffer = await openNote('/notes/a.org', 'text');

  await useBufferStore().renameFile('notes/a.org', '/notes/a.org');

  expect(buffer.path).toBe('/notes/a.org');
  expect(files.has('/notes/a.org')).toBe(true);
});

const rejection = (reason: string) =>
  expect.objectContaining({ name: 'ErrorBufferRenameRejected', reason });

test('renameFile passes the current session and refuses to overwrite', async () => {
  await openNote('/notes/a.org', 'text');

  await useBufferStore().renameFile('/notes/a.org', '/notes/b.org');

  expect(renameCalls[0]).toEqual(['/notes/a.org', '/notes/b.org', { overwrite: false, sessionId: 7 }]);
});

test('renameFile refuses when two open buffers point at the same file', async () => {
  await openNote('/notes/a.org', 'text');
  await openNote('notes/a.org', 'text');

  await expect(useBufferStore().renameFile('/notes/a.org', '/notes/b.org')).rejects.toEqual(
    rejection('ambiguous-buffer'),
  );
  expect(files.has('/notes/a.org')).toBe(true);
});

test('renameFile refuses a destination owned by another open buffer even without a file', async () => {
  await openNote('/notes/a.org', 'mine');
  const other = await openNote('/notes/b.org', 'other');
  other.setText('unsaved other');
  files.delete('/notes/b.org');

  await expect(useBufferStore().renameFile('/notes/a.org', '/notes/b.org')).rejects.toBeInstanceOf(
    ErrorFileAlreadyExists,
  );
  expect(useBufferStore().getBufferByUri('file:///notes/b.org')).toBe(other);
});

test('renameFile refuses to change whether a note is encrypted', async () => {
  await openNote('/notes/a.org', 'text');

  await expect(useBufferStore().renameFile('/notes/a.org', '/notes/a.org.gpg')).rejects.toEqual(
    rejection('encryption-change'),
  );
});

test('renameFile refuses a read-only destination', async () => {
  await openNote('/notes/a.org', 'text');
  readOnlyPaths.add('/notes/b.org');

  await expect(useBufferStore().renameFile('/notes/a.org', '/notes/b.org')).rejects.toEqual(
    rejection('read-only-target'),
  );
});

test('renameFile refuses when the file on disk changed under the open buffer', async () => {
  await openNote('/notes/a.org', 'mine');
  files.set('/notes/a.org', encode('replaced by someone else'));

  await expect(useBufferStore().renameFile('/notes/a.org', '/notes/b.org')).rejects.toEqual(
    rejection('buffer-changed'),
  );
  expect(decode(files.get('/notes/a.org'))).toBe('replaced by someone else');
  expect(files.has('/notes/b.org')).toBe(false);
});

test('renameFile refuses when a different buffer is open than the caller expects', async () => {
  const expected = await openNote('/notes/x.org', 'x');
  await openNote('/notes/a.org', 'text');

  await expect(
    useBufferStore().renameFile('/notes/a.org', '/notes/b.org', { expectedBuffer: expected }),
  ).rejects.toEqual(rejection('buffer-changed'));
});

test('renameFile never turns a stale open-buffer request into a closed-file move', async () => {
  const expected = await openNote('/notes/x.org', 'x');
  files.set('/notes/a.org', encode('closed'));

  await expect(
    useBufferStore().renameFile('/notes/a.org', '/notes/b.org', { expectedBuffer: expected }),
  ).rejects.toEqual(rejection('buffer-changed'));
  expect(files.has('/notes/a.org')).toBe(true);
});

test('renameFile cancels the move when beforeMove declines', async () => {
  const buffer = await openNote('/notes/a.org', 'text');

  await expect(
    useBufferStore().renameFile('/notes/a.org', '/notes/b.org', { beforeMove: async () => false }),
  ).rejects.toEqual(rejection('superseded'));
  expect(buffer.path).toBe('/notes/a.org');
  expect(files.has('/notes/a.org')).toBe(true);
});

test('renameFile keeps the buffer pinned against cleanup while it waits for sync', async () => {
  const buffer = await openNote('/notes/a.org', 'old');
  buffer.setText('new');
  useBufferStore().releaseBuffer(buffer.uri);
  sync.mockImplementationOnce(async () => {
    useBufferStore().cleanup();
  });

  await useBufferStore().renameFile('/notes/a.org', '/notes/b.org');

  expect(useBufferStore().getBufferByUri('file:///notes/b.org')).toBe(buffer);
});

test('renameFile still moves the file when the sync flush fails', async () => {
  const buffer = await openNote('/notes/a.org', 'old');
  buffer.setText('new');
  sync.mockRejectedValueOnce(new TypeError('offline'));

  await useBufferStore().renameFile('/notes/a.org', '/notes/b.org');

  expect(decode(files.get('/notes/b.org'))).toBe('new');
});

test('renameFile points tabs of a closed file at the new path', async () => {
  files.set('/notes/a.org', encode('closed'));
  tabs.push(fakeTab('t1', '/notes/a.org'));

  await useBufferStore().renameFile('/notes/a.org', '/notes/b.org');

  expect(tabs[0]?.router.currentRoute.value.params.path).toBe('/notes/b.org');
});

test('renameFile saves edits typed during a rename that was then refused', async () => {
  const buffer = await openNote('/notes/a.org', 'old');
  buffer.setText('saved before');

  await expect(
    useBufferStore().renameFile('/notes/a.org', '/notes/b.org', {
      beforeMove: async () => {
        buffer.setText('typed during the move');
        return false;
      },
    }),
  ).rejects.toEqual(rejection('superseded'));
  await vi.advanceTimersByTimeAsync(0);

  expect(decode(files.get('/notes/a.org'))).toBe('typed during the move');
});

test('renameFile does not restart autosave for a buffer closed while it renamed', async () => {
  const buffer = await openNote('/notes/a.org', 'old');
  const store = useBufferStore();

  await expect(
    store.renameFile('/notes/a.org', '/notes/b.org', {
      beforeMove: async () => {
        await store.closeBuffer(buffer.uri, true);
        return false;
      },
    }),
  ).rejects.toEqual(rejection('superseded'));
  buffer.setText('after close');
  await vi.advanceTimersByTimeAsync(200);

  expect(decode(files.get('/notes/a.org'))).toBe('old');
});

test('renameFile refuses a closed-file move when the file is opened during the wait', async () => {
  files.set('/notes/a.org', encode('closed'));
  const store = useBufferStore();

  await expect(
    store.renameFile('/notes/a.org', '/notes/b.org', {
      beforeMove: async () => {
        await store.getOrCreateBuffer('file:///notes/a.org');
        return true;
      },
    }),
  ).rejects.toEqual(rejection('buffer-changed'));
  expect(files.has('/notes/a.org')).toBe(true);
});

test('renameFile lets a save queued behind it write to the new path', async () => {
  const buffer = await openNote('/notes/a.org', 'old');
  const store = useBufferStore();
  let queuedSave: Promise<void> | undefined;

  await store.renameFile('/notes/a.org', '/notes/b.org', {
    beforeMove: async () => {
      buffer.setText('queued edit');
      queuedSave = store.saveAllBuffers();
      return true;
    },
  });
  await queuedSave;

  expect(decode(files.get('/notes/b.org'))).toBe('queued edit');
  expect(files.has('/notes/a.org')).toBe(false);
});

test('renameFile refuses to move a closed file onto another open buffer without a file', async () => {
  files.set('/notes/a.org', encode('closed'));
  const other = await openNote('/notes/b.org', 'other');
  other.setText('unsaved other');
  files.delete('/notes/b.org');

  await expect(useBufferStore().renameFile('/notes/a.org', '/notes/b.org')).rejects.toBeInstanceOf(
    ErrorFileAlreadyExists,
  );
  expect(decode(files.get('/notes/a.org'))).toBe('closed');
  expect(useBufferStore().getBufferByUri('file:///notes/b.org')).toBe(other);
});

test('renameFile saves before the sync flush and waits for it at most 10 seconds', async () => {
  const buffer = await openNote('/notes/a.org', 'old');
  buffer.setText('new');
  let savedAtSyncStart: string | undefined;
  sync.mockImplementationOnce(() => {
    savedAtSyncStart = decode(files.get('/notes/a.org'));
    return new Promise<void>(() => undefined);
  });

  const renamed = useBufferStore().renameFile('/notes/a.org', '/notes/b.org');
  await vi.advanceTimersByTimeAsync(9_999);
  expect(files.has('/notes/a.org')).toBe(true);
  await vi.advanceTimersByTimeAsync(1);
  await renamed;

  expect(savedAtSyncStart).toBe('new');
  expect(decode(files.get('/notes/b.org'))).toBe('new');
});
