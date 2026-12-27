import { beforeEach, expect, test, vi } from 'vitest';
import type { Buffer, LocalFile, SyncedFile } from 'orgnote-api';

const mocks = vi.hoisted(() => ({
  open: vi.fn(),
  close: vi.fn(),
  sync: vi.fn(async () => undefined),
  logout: vi.fn(async () => undefined),
  withSyncWriter: vi.fn(async (run: () => Promise<unknown>) => run()),
  scan: vi.fn<(fs?: { parked?: boolean }) => Promise<LocalFile[]>>(async () => []),
  prepareLocalDataWipe: vi.fn(),
  commitLocalDataWipe: vi.fn(),
  cancelLocalDataWipe: vi.fn(),
  fsName: 'simple-fs',
  reportWarning: vi.fn(),
  files: {} as Record<string, SyncedFile>,
  steps: [] as string[],
  buffersError: undefined as Error | undefined,
}));

vi.mock('orgnote-api', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  scanLocalFiles: mocks.scan,
}));
vi.mock('src/boot/api', () => ({
  api: {
    core: {
      useSync: () => ({ stateData: { files: mocks.files }, sync: mocks.sync }),
      useBuffers: () => {
        if (mocks.buffersError) throw mocks.buffersError;
        return { allBuffers: [] };
      },
      useFileSystemManager: () => ({ currentFsName: mocks.fsName, currentFs: {} }),
      useAuth: () => ({ logout: mocks.logout }),
    },
    ui: { useModal: () => ({ open: mocks.open, close: mocks.close }) },
  },
}));
vi.mock('src/boot/report', () => ({ reporter: { reportWarning: mocks.reportWarning } }));
vi.mock('src/utils/local-data-wipe', () => ({
  LocalDataWipeBusyError: class extends Error {},
  prepareLocalDataWipe: mocks.prepareLocalDataWipe,
  commitLocalDataWipe: mocks.commitLocalDataWipe,
  cancelLocalDataWipe: mocks.cancelLocalDataWipe,
}));
vi.mock('src/infrastructure/sync/sync-cycle', () => ({ withSyncWriter: mocks.withSyncWriter }));
vi.mock('src/infrastructure/file-systems/simple-fs', () => ({
  SIMPLE_FS_NAME: 'simple-fs',
  useSimpleFs: () => ({ parked: true }),
}));
vi.mock('src/containers/LocalDataWipeReview.vue', () => ({ default: {} }));

const synced = (extra: Partial<SyncedFile> = {}): SyncedFile => ({
  mtime: 1,
  size: 1,
  status: 'synced',
  ...extra,
});

const answer = (confirmed: boolean) =>
  mocks.open.mockImplementationOnce(async (_component, { modalProps }) => {
    mocks.steps.push(`review:${modalProps.summary.unsynced}`);
    modalProps.resolver(confirmed);
    return mocks.close.mock.calls.at(-1)?.[0];
  });

beforeEach(() => {
  vi.clearAllMocks();
  mocks.steps.length = 0;
  mocks.buffersError = undefined;
  mocks.files = {};
  mocks.fsName = 'simple-fs';
  mocks.scan.mockResolvedValue([]);
  mocks.prepareLocalDataWipe.mockImplementation(() => {
    mocks.steps.push('prepare');
    return Promise.resolve({ owner: 'tab', stop: () => undefined, isLost: () => false });
  });
  mocks.commitLocalDataWipe.mockImplementation(() => {
    mocks.steps.push('commit');
    return Promise.resolve(true);
  });
  mocks.withSyncWriter.mockImplementation(async (run) => run());
  mocks.cancelLocalDataWipe.mockImplementation(() => void mocks.steps.push('cancel'));
  mocks.sync.mockImplementation(async () => void mocks.steps.push('quiesce'));
  mocks.logout.mockImplementation(async () => void mocks.steps.push('logout'));
  vi.stubGlobal('location', { reload: () => mocks.steps.push('reload') });
});

test('summarizeLocalData counts saved-but-unsynced, pending and never-synced work', async () => {
  const { summarizeLocalData } = await import('./clear-local-data');
  const files = {
    '/ok.org': synced(),
    '/saved.org': synced(),
    '/pending.org': synced({ attemptedHash: 'h' }),
    '/dirty.org': synced({ status: 'dirty' }),
    '/conflict.org': synced({ status: 'conflict' }),
    '/held.org': synced({ deletionHeld: true }),
  };
  const localFiles = [
    { path: '/ok.org', mtime: 1, size: 1 },
    { path: '/saved.org', mtime: 2, size: 1 },
    { path: '/new.org', mtime: 1, size: 1 },
  ];
  const buffers = [
    { rawContent: new Uint8Array([1]), metadata: { originalRawContent: new Uint8Array([2]) } },
  ] as unknown as Buffer[];

  expect(summarizeLocalData({ files, localFiles, buffers, fsName: 'simple-fs', parkedAppNotes: 0 })).toEqual({
    unsaved: 1,
    unsynced: 4,
    conflicts: 1,
    held: 1,
    parkedAppNotes: 0,
    unknown: false,
    appStorage: true,
  });
  expect(summarizeLocalData({ files: {}, buffers: [], fsName: 'electron' })).toMatchObject({
    unknown: true,
    appStorage: false,
  });
});

test('clearLocalData does nothing when the review is cancelled', async () => {
  const { clearLocalData } = await import('./clear-local-data');
  answer(false);
  await clearLocalData();
  expect(mocks.steps).toEqual(['review:0']);
  expect(mocks.commitLocalDataWipe).not.toHaveBeenCalled();
});

test('clearLocalData freezes sync, rechecks, then reloads without waiting for sign-out', async () => {
  const { clearLocalData } = await import('./clear-local-data');
  answer(true);
  mocks.logout.mockImplementation(() => new Promise(() => undefined));
  await clearLocalData();
  expect(mocks.steps).toEqual(['review:0', 'prepare', 'quiesce', 'commit', 'reload']);
  expect(mocks.logout).toHaveBeenCalledOnce();
});

test('clearLocalData asks again when more work appears after sync stops', async () => {
  const { clearLocalData } = await import('./clear-local-data');
  answer(true);
  answer(false);
  mocks.sync.mockImplementationOnce(async () => {
    mocks.steps.push('quiesce');
    mocks.files = { '/late.org': synced({ status: 'dirty' }) };
  });
  await clearLocalData();
  expect(mocks.steps).toEqual(['review:0', 'prepare', 'quiesce', 'cancel', 'review:1']);
  expect(mocks.commitLocalDataWipe).not.toHaveBeenCalled();
});

test('clearLocalData asks again when a running sync does not settle in time', async () => {
  vi.useFakeTimers();
  const { clearLocalData } = await import('./clear-local-data');
  answer(true);
  answer(false);
  mocks.sync.mockImplementationOnce(() => new Promise(() => undefined));
  const done = clearLocalData();
  await vi.advanceTimersByTimeAsync(5_000);
  await done;
  vi.useRealTimers();
  expect(mocks.steps).toEqual(['review:0', 'prepare', 'cancel', 'review:0']);
  expect(mocks.commitLocalDataWipe).not.toHaveBeenCalled();
});

test('clearLocalData counts notes kept inside the app from an inactive vault', async () => {
  const { clearLocalData } = await import('./clear-local-data');
  mocks.fsName = 'electron';
  mocks.scan.mockImplementation(async (fs) =>
    fs?.parked ? [{ path: '/old.org', mtime: 1, size: 1 }] : [],
  );
  let shown: { parkedAppNotes: number; appStorage: boolean } | undefined;
  mocks.open.mockImplementationOnce(async (_component, { modalProps }) => {
    shown = modalProps.summary;
    return undefined;
  });
  await clearLocalData();
  expect(shown).toMatchObject({ parkedAppNotes: 1, appStorage: false });
});

test('clearLocalData still wipes when the server sign-out fails', async () => {
  const { clearLocalData } = await import('./clear-local-data');
  answer(true);
  mocks.logout.mockRejectedValueOnce(new Error('offline'));
  await clearLocalData();
  await vi.waitFor(() => expect(mocks.reportWarning).toHaveBeenCalledOnce());
  expect(mocks.steps.at(-1)).toBe('reload');
});

test('clearLocalData asks again when the quiescing sync fails instead of trusting the count', async () => {
  const { clearLocalData } = await import('./clear-local-data');
  answer(true);
  let shown: { unknown: boolean } | undefined;
  mocks.open.mockImplementationOnce(async (_component, { modalProps }) => {
    shown = modalProps.summary;
    return undefined;
  });
  mocks.sync.mockRejectedValueOnce(new Error('offline'));
  await clearLocalData();
  expect(shown?.unknown).toBe(true);
  expect(mocks.commitLocalDataWipe).not.toHaveBeenCalled();
});

test('clearLocalData waits for writers in other tabs before recounting', async () => {
  const { clearLocalData } = await import('./clear-local-data');
  answer(true);
  mocks.withSyncWriter.mockImplementationOnce(async (run) => {
    mocks.steps.push('writer');
    return run();
  });
  await clearLocalData();
  expect(mocks.steps).toEqual(['review:0', 'prepare', 'quiesce', 'writer', 'commit', 'logout', 'reload']);
});

test('clearLocalData aborts without wiping when its pause was lost before commit', async () => {
  const { clearLocalData } = await import('./clear-local-data');
  answer(true);
  mocks.commitLocalDataWipe.mockResolvedValueOnce(false);
  await expect(clearLocalData()).rejects.toThrow();
  expect(mocks.logout).not.toHaveBeenCalled();
  expect(mocks.steps).not.toContain('reload');
});

test('clearLocalData lifts its pause and stops when the recount throws', async () => {
  const { clearLocalData } = await import('./clear-local-data');
  answer(true);
  mocks.sync.mockImplementationOnce(async () => {
    mocks.steps.push('quiesce');
    mocks.buffersError = new Error('buffers unavailable');
  });
  await clearLocalData();
  expect(mocks.steps).toEqual(['review:0', 'prepare', 'quiesce', 'cancel']);
  expect(mocks.reportWarning).toHaveBeenCalledOnce();
  expect(mocks.commitLocalDataWipe).not.toHaveBeenCalled();
});
