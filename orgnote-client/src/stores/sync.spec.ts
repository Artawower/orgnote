import { test, expect, vi, beforeEach } from 'vitest';
import { setActivePinia, createPinia } from 'pinia';
import { createApp, ref } from 'vue';
import persistedState from 'pinia-plugin-persistedstate';
import type { SyncPlan } from 'orgnote-api';

const mockEnqueuePlanOperations = vi.fn();
const mockIsPlanEmpty = vi.fn();
const mockRecoverState = vi.fn(async () => undefined);
const mockCreateSyncPlan = vi.fn();
const mockReportError = vi.fn();

let mockUserActive: string | undefined = 'pro';
const mockUserExists = ref(true);
const mockNotify = vi.fn();
let mockUserAnonymous = false;
let mockIsSelfHosted = false;
let mockSyncType: string = 'api';
let mockApiUrl = '/v1';
let mockUserId = 'user';
let mockRoot = '/vault';

vi.mock('src/infrastructure/repositories', () => ({getDatabase: () => ({})}));
vi.mock('src/infrastructure/stores/conflict-store', () => ({
  createConflictStore: (_db: unknown, binding: string) => ({binding, list: async () => []}),
}));

vi.mock('src/boot/api', () => ({
  api: {
    core: {
      useNotifications: () => ({ notify: mockNotify }),
      useAuth: vi.fn(() => ({
        get user() {
          return mockUserExists.value
            ? { id: mockUserId, active: mockUserActive, isAnonymous: mockUserAnonymous }
            : undefined;
        },
      })),
      useConfig: vi.fn(() => ({
        get config() {
          return {
            network: { apiUrl: mockApiUrl },
            synchronization: { type: mockSyncType },
          };
        },
      })),
    },
  },
}));

vi.mock('./server-environment', () => ({
  useServerEnvironmentStore: () => ({
    get isSelfHosted() {
      return mockIsSelfHosted;
    },
  }),
}));

vi.mock('src/infrastructure/sync', () => ({
  enqueuePlanOperations: mockEnqueuePlanOperations,
  isPlanEmpty: mockIsPlanEmpty,
}));

vi.mock('orgnote-api', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();

  class InvalidSyncResponseError extends Error {
    details: unknown;

    constructor(message: string, details: unknown) {
      super(message);
      this.details = details;
    }
  }

  class InvalidSyncChangesResponseError extends InvalidSyncResponseError {
    constructor(details: unknown) {
      super('invalid sync changes response', details);
    }
  }

  class InvalidSyncFileResponseError extends InvalidSyncResponseError {
    constructor(details: unknown) {
      super('invalid sync file response', details);
    }
  }

  return {
    ...actual,
    recoverState: mockRecoverState,
    createSyncPlan: mockCreateSyncPlan,
    I18N: { SYNC_INVALID_API_RESPONSE: 'sync invalid API response' },
    InvalidSyncResponseError,
    InvalidSyncChangesResponseError,
    InvalidSyncFileResponseError,
  };
});

vi.mock('src/boot/i18n', () => ({
  i18n: {
    global: {
      t: (key: string) => `translated:${key}`,
    },
  },
}));

vi.mock('src/boot/report', () => ({
  reporter: { reportError: mockReportError },
}));

const getSnapshot = vi.fn();
vi.mock('src/boot/axios', () => ({
  api: { get: getSnapshot },
  sdk: { sync: {} },
}));

vi.mock('./file-system-manager', () => ({
  useFileSystemManagerStore: vi.fn(() => ({
    currentSession: { id: 1, fs: {}, fsName: 'test', root: mockRoot, storageKey: 'test' },
  })),
}));

const createEmptyPlan = (): SyncPlan => ({
  toUpload: [],
  toDownload: [],
  toDeleteLocal: [],
  toDeleteRemote: [],
  unchangedPaths: [],
  serverTime: '2024-01-01T00:00:00Z',
});

const createNonEmptyPlan = (): SyncPlan => ({
  ...createEmptyPlan(),
  toUpload: [{ path: '/note.org', mtime: 1000, size: 100 }],
});

beforeEach(() => {
  vi.clearAllMocks();
  mockUserId = 'user';
  mockRoot = '/vault';
  mockCreateSyncPlan.mockReset();
  mockEnqueuePlanOperations.mockReset();
  setActivePinia(createPinia());
  mockUserActive = 'pro';
  mockUserExists.value = true;
  mockUserAnonymous = false;
  mockIsSelfHosted = false;
  mockSyncType = 'api';
  mockApiUrl = '/v1';
});

test('sync does not create plan when user is not active', async () => {
  mockUserActive = undefined;
  const { useSyncStore } = await import('./sync');
  const store = useSyncStore();

  await store.sync();

  expect(mockRecoverState).not.toHaveBeenCalled();
  expect(mockEnqueuePlanOperations).not.toHaveBeenCalled();
});

test('sync blocks unauthenticated self-hosted users', async () => {
  mockUserExists.value = false;
  mockIsSelfHosted = true;
  const { useSyncStore } = await import('./sync');
  const store = useSyncStore();

  await store.sync();

  expect(mockRecoverState).not.toHaveBeenCalled();
});

test('sync creates a plan for an inactive self-hosted user', async () => {
  mockUserActive = undefined;
  mockIsSelfHosted = true;
  mockRecoverState.mockResolvedValueOnce(undefined);
  mockCreateSyncPlan.mockResolvedValueOnce(createNonEmptyPlan());
  mockIsPlanEmpty.mockReturnValueOnce(false);
  const { useSyncStore } = await import('./sync');
  const store = useSyncStore();

  await store.sync();

  expect(mockRecoverState).toHaveBeenCalled();
  expect(mockEnqueuePlanOperations).toHaveBeenCalled();
});

test('sync blocks anonymous self-hosted users', async () => {
  mockUserActive = undefined;
  mockUserAnonymous = true;
  mockIsSelfHosted = true;
  const { useSyncStore } = await import('./sync');
  const store = useSyncStore();

  await store.sync();

  expect(mockRecoverState).not.toHaveBeenCalled();
});

test('sync does not create plan when sync type is none', async () => {
  mockSyncType = 'none';
  const { useSyncStore } = await import('./sync');
  const store = useSyncStore();

  await store.sync();

  expect(mockRecoverState).not.toHaveBeenCalled();
  expect(mockEnqueuePlanOperations).not.toHaveBeenCalled();
});

test('sync does not create plan when user.active is empty string', async () => {
  mockUserActive = '';
  const { useSyncStore } = await import('./sync');
  const store = useSyncStore();

  await store.sync();

  expect(mockRecoverState).not.toHaveBeenCalled();
});

test('sync proceeds to plan creation when user is active and sync type is api', async () => {
  mockRecoverState.mockResolvedValueOnce(undefined);
  mockCreateSyncPlan.mockResolvedValueOnce(createNonEmptyPlan());
  mockIsPlanEmpty.mockReturnValueOnce(false);

  const { useSyncStore } = await import('./sync');
  const store = useSyncStore();

  await store.sync();

  expect(mockRecoverState).toHaveBeenCalled();
  expect(mockCreateSyncPlan).toHaveBeenCalledWith(
    expect.objectContaining({
      rootPath: '/',
      enableContentHashCheck: true,
    }),
  );
  expect(mockEnqueuePlanOperations).toHaveBeenCalled();
});

test('sync skips queueing when plan is empty', async () => {
  mockRecoverState.mockResolvedValueOnce(undefined);
  mockCreateSyncPlan.mockResolvedValueOnce(createEmptyPlan());
  mockIsPlanEmpty.mockReturnValueOnce(true);

  const { useSyncStore } = await import('./sync');
  const store = useSyncStore();

  await store.sync();

  expect(mockEnqueuePlanOperations).not.toHaveBeenCalled();
});

test('sync stores plan in currentPlan before execution', async () => {
  const plan = createNonEmptyPlan();

  mockRecoverState.mockResolvedValueOnce(undefined);
  mockCreateSyncPlan.mockResolvedValueOnce(plan);
  mockIsPlanEmpty.mockReturnValueOnce(false);
  mockEnqueuePlanOperations.mockImplementation(() => undefined);

  const { useSyncStore } = await import('./sync');
  const store = useSyncStore();

  await store.sync();

  expect(store.currentPlan).toBeNull();
});

test('sync replans once when an operation invalidates a file watermark', async () => {
  mockRecoverState.mockResolvedValue(undefined);
  mockCreateSyncPlan
    .mockResolvedValueOnce(createNonEmptyPlan())
    .mockResolvedValueOnce(createEmptyPlan());
  mockIsPlanEmpty.mockReturnValueOnce(false).mockReturnValueOnce(true);

  const { useSyncStore } = await import('./sync');
  const store = useSyncStore();
  store.stateData = {
    files: {
      '/deleted.org': {
        mtime: 100,
        size: 10,
        version: 8,
        status: 'synced',
        syncedAt: '2026-07-25T10:00:00Z',
      },
    },
  };
  mockEnqueuePlanOperations.mockImplementationOnce(async () => {
    store.stateData!.files['/deleted.org'] = {
      mtime: 100,
      size: 10,
      version: 8,
      status: 'pending',
    };
  });

  await store.sync();

  expect(mockCreateSyncPlan).toHaveBeenCalledTimes(2);
  expect(mockEnqueuePlanOperations).toHaveBeenCalledTimes(1);
});

test('sync reports error and returns null plan when recoverState fails', async () => {
  const error = new Error('state recovery failed');
  mockRecoverState.mockRejectedValueOnce(error);

  const { useSyncStore } = await import('./sync');
  const store = useSyncStore();

  await store.sync();

  expect(mockReportError).toHaveBeenCalledWith(error);
  expect(mockEnqueuePlanOperations).not.toHaveBeenCalled();
});

test('sync reports error and returns null plan when createSyncPlan fails', async () => {
  const error = new Error('plan creation failed');
  mockRecoverState.mockResolvedValueOnce(undefined);
  mockCreateSyncPlan.mockRejectedValueOnce(error);

  const { useSyncStore } = await import('./sync');
  const store = useSyncStore();

  await store.sync();

  expect(mockReportError).toHaveBeenCalledWith(error);
  expect(mockEnqueuePlanOperations).not.toHaveBeenCalled();
});

test('sync reports invalid API response without pausing retries', async () => {
  const { InvalidSyncChangesResponseError } = await import('orgnote-api');
  const error = new InvalidSyncChangesResponseError({
    operation: 'syncChangesGet',
    reason: 'missing_data',
    responseKind: 'html',
    topLevelKeys: [],
    dataKeys: [],
  });
  mockRecoverState.mockResolvedValue(undefined);
  mockCreateSyncPlan.mockRejectedValue(error);

  const { useSyncStore } = await import('./sync');
  const store = useSyncStore();

  await store.sync();
  await store.sync();

  expect(mockCreateSyncPlan).toHaveBeenCalledTimes(2);
  expect(mockReportError).toHaveBeenCalledWith(
    error,
    expect.objectContaining({
      id: 'sync-invalid-api-response',
      message: 'translated:sync invalid API response',
      stored: true,
    }),
  );
  expect(mockEnqueuePlanOperations).not.toHaveBeenCalled();
});

test('sync reports invalid file response and clears current plan', async () => {
  const { InvalidSyncFileResponseError } = await import('orgnote-api');
  const error = new InvalidSyncFileResponseError({
    operation: 'syncFilesGet',
    path: '/note.org',
    reason: 'missing_content_hash',
    responseKind: 'array-buffer',
  });
  const plan = createNonEmptyPlan();
  mockRecoverState.mockResolvedValue(undefined);
  mockCreateSyncPlan.mockResolvedValue(plan);
  mockIsPlanEmpty.mockReturnValue(false);
  mockEnqueuePlanOperations.mockRejectedValue(error);

  const { useSyncStore } = await import('./sync');
  const store = useSyncStore();

  await store.sync();
  await store.sync();

  expect(mockEnqueuePlanOperations).toHaveBeenCalledTimes(2);
  expect(store.currentPlan).toBeNull();
  expect(mockReportError).toHaveBeenCalledWith(
    error,
    expect.objectContaining({ id: 'sync-invalid-api-response', stored: true }),
  );
});

test('reset clears currentPlan', async () => {
  const { useSyncStore } = await import('./sync');
  const store = useSyncStore();

  await store.reset();

  expect(store.currentPlan).toBeNull();
});

test('sync refuses to reuse a plan after an account, server or vault change', async () => {
  const { useSyncStore } = await import('./sync');
  const store = useSyncStore();
  mockCreateSyncPlan.mockResolvedValueOnce(createNonEmptyPlan());
  const plan = await store.createPlan();
  mockUserId = 'other';
  await expect(store.executePlan(plan!)).rejects.toThrow('no longer current');
  mockUserId = 'user';
  mockApiUrl = '/other';
  await expect(store.executePlan(plan!)).rejects.toThrow('no longer current');
  mockApiUrl = '/v1';
  mockRoot = '/other';
  await expect(store.executePlan(plan!)).rejects.toThrow('no longer current');
  await store.sync();
  expect(mockCreateSyncPlan).toHaveBeenCalledOnce();
  expect(mockEnqueuePlanOperations).not.toHaveBeenCalled();
});

test('sync replans only once after a stale queue observation', async () => {
  const { useSyncStore } = await import('./sync');
  const stale = Object.assign(new Error(), { name: 'SyncReplanError' });
  mockCreateSyncPlan.mockResolvedValue(createNonEmptyPlan());
  mockIsPlanEmpty.mockReturnValue(false);
  mockEnqueuePlanOperations.mockRejectedValue(new Error('Task failed', { cause: stale }));
  await useSyncStore().sync();
  expect(mockCreateSyncPlan).toHaveBeenCalledTimes(2);
  expect(mockEnqueuePlanOperations).toHaveBeenCalledTimes(2);
});

test('reset invalidates in-flight work and preserves conflicts without deletion evidence', async () => {
  const { useSyncStore } = await import('./sync');
  const store = useSyncStore();
  mockCreateSyncPlan.mockResolvedValue(createNonEmptyPlan());
  mockIsPlanEmpty.mockReturnValue(false);
  let finish!: () => void;
  const done = new Promise<void>((resolve) => {
    finish = resolve;
  });
  mockEnqueuePlanOperations.mockReturnValueOnce(done);
  const syncing = store.sync();
  await vi.waitFor(() => expect(mockEnqueuePlanOperations).toHaveBeenCalledOnce());
  const id = mockEnqueuePlanOperations.mock.calls[0]![1];
  const binding = store.getBinding(id)!;
  const file = { mtime: 1, size: 1, version: 7, status: 'synced' } as const;
  await binding.state.setFile('/file', file);
  await binding.state.setFile('/review', { ...file, conflictPath: '/copy' });
  const oldData = store.stateData;
  await store.reset();
  expect(store.getBinding(id)).toBeUndefined();
  expect(binding.isCurrent()).toBe(false);
  await expect(binding.state.setFile('/file', file)).rejects.toThrow('no longer current');
  finish();
  await syncing;
  setActivePinia(createPinia());
  const restarted = useSyncStore();
  restarted.stateData = oldData;
  await restarted.createPlan();
  expect(restarted.getBinding(id)).toBeUndefined();
  expect(restarted.stateData?.files['/file']).toBeUndefined();
  expect(restarted.stateData?.files['/review']).toMatchObject({
    status: 'conflict',
    conflictPath: '/copy',
    version: undefined,
  });
});

const stablePath = '/stable.org';
const stableFile = {
  mtime: 1,
  size: 1,
  status: 'synced',
  syncedAt: '2023-01-01T00:00:00Z',
} as const;

test('sync checkpoints unchanged files only after successful execution, not preview or failure', async () => {
  const { useSyncStore } = await import('./sync');
  const store = useSyncStore();
  const plan = { ...createNonEmptyPlan(), unchangedPaths: [stablePath] };
  mockCreateSyncPlan.mockResolvedValue(plan);
  mockIsPlanEmpty.mockReturnValue(false);
  mockEnqueuePlanOperations.mockRejectedValueOnce(new Error('queue failed'));
  await store.createPlan();
  store.stateData!.files[stablePath] = stableFile;
  await store.createPlan();
  expect(store.stateData?.files[stablePath]?.syncedAt).toBe(stableFile.syncedAt);
  await store.sync();
  expect(store.stateData?.files[stablePath]?.syncedAt).toBe(stableFile.syncedAt);
  await store.sync();
  expect(store.stateData?.files[stablePath]?.syncedAt).toBe(plan.serverTime);
});

test('sync withholds checkpoints and notifies about existing conflicts and blocked paths without logging', async () => {
  const { useSyncStore } = await import('./sync');
  const store = useSyncStore();
  const plan = { ...createEmptyPlan(), unchangedPaths: [stablePath], blocked: ['/blocked.org'] };
  mockCreateSyncPlan.mockResolvedValue(plan);
  mockIsPlanEmpty.mockReturnValue(true);
  await store.createPlan();
  store.stateData!.files[stablePath] = stableFile;
  store.stateData!.files['/note.org'] = {
    ...stableFile,
    status: 'conflict',
    conflictPath: '/copy.org',
  };
  await store.sync();
  expect(store.stateData?.files[stablePath]?.syncedAt).toBe(stableFile.syncedAt);
  expect(store.stateData?.files['/note.org']?.syncedAt).toBe(stableFile.syncedAt);
  expect(mockEnqueuePlanOperations).not.toHaveBeenCalled();
  expect(mockNotify).toHaveBeenCalledWith(
    expect.objectContaining({ description: '/note.org → /copy.org' }),
  );
  expect(mockNotify).toHaveBeenCalledWith(expect.objectContaining({ description: '/blocked.org' }));
  expect(mockReportError).not.toHaveBeenCalled();
});

test('sync invalidates queued work across immediate logout and login to the same account', async () => {
  const { useSyncStore } = await import('./sync');
  const store = useSyncStore();
  mockCreateSyncPlan.mockResolvedValue({ ...createNonEmptyPlan(), unchangedPaths: [stablePath] });
  mockIsPlanEmpty.mockReturnValue(false);
  const queued = Promise.withResolvers<void>();
  mockEnqueuePlanOperations.mockReturnValueOnce(queued.promise);
  const syncing = store.sync();
  await vi.waitFor(() => expect(mockEnqueuePlanOperations).toHaveBeenCalledOnce());
  const id = mockEnqueuePlanOperations.mock.calls[0]![1];
  const binding = store.getBinding(id)!;
  await binding.state.setFile(stablePath, stableFile);
  mockUserExists.value = false;
  mockUserExists.value = true;
  queued.resolve();
  await syncing;
  expect(store.getBinding(id)).toBeUndefined();
  expect(binding.isCurrent()).toBe(false);
  expect(store.stateData?.files[stablePath]?.syncedAt).toBe(stableFile.syncedAt);
});

test('sync persists deletion holds and upload attempts before a transfer can start', async () => {
  const { useSyncStore } = await import('./sync');
  const pinia = createPinia().use(persistedState);
  createApp({}).use(pinia);
  const store = useSyncStore(pinia);
  const plan = { ...createNonEmptyPlan(), blocked: [stablePath], heldDeletions: [{ path: stablePath, version: 1 }] };
  mockCreateSyncPlan.mockResolvedValue(plan);
  mockIsPlanEmpty.mockReturnValue(false);
  await store.createPlan();
  store.stateData!.files[stablePath] = { ...stableFile, version: 1 };
  mockEnqueuePlanOperations.mockImplementationOnce(async (_, id) => {
    await store.getBinding(id)!.state.setFile('/note.org', { ...stableFile, attemptedHash: 'B' });
    const restart = createPinia().use(persistedState);
    createApp({}).use(restart);
    const files = useSyncStore(restart).stateData?.files;
    return {
      held: files?.[stablePath]?.deletionHeld,
      attempt: files?.['/note.org']?.attemptedHash,
    };
  });
  await store.sync();
  await expect(mockEnqueuePlanOperations.mock.results[0]?.value).resolves.toEqual({
    held: true,
    attempt: 'B',
  });
});


test('sync pins generation before transfers and advances only after an unblocked success', async () => {
  const { useSyncStore } = await import('./sync');
  const store = useSyncStore();
  const plan = { ...createNonEmptyPlan(), generation: 'gen', checkpoint: 'next' };
  mockCreateSyncPlan.mockResolvedValue(plan);
  mockIsPlanEmpty.mockReturnValue(false);
  await store.createPlan();
  expect(store.stateData?.checkpoint).toBeUndefined();
  mockEnqueuePlanOperations.mockImplementationOnce(async () => {
    expect(store.stateData?.generation).toBe('gen');
    throw new Error('failed');
  });
  await store.sync();
  expect(store.stateData?.generation).toBe('gen');
  expect(store.stateData?.checkpoint).toBeUndefined();
  await store.sync();
  expect(store.stateData?.checkpoint).toBe('next');
  mockCreateSyncPlan.mockResolvedValue({ ...plan, checkpoint: 'held', blocked: ['/file'] });
  await store.sync();
  expect(store.stateData?.checkpoint).toBe('next');
});

test('sync rejects generation changes and downgrade after reauthentication', async () => {
  const { useSyncStore } = await import('./sync');
  const store = useSyncStore();
  mockCreateSyncPlan.mockResolvedValueOnce({ ...createEmptyPlan(), generation: 'gen', checkpoint: 'one' });
  mockIsPlanEmpty.mockReturnValueOnce(true);
  await store.sync();
  mockUserExists.value = false;
  mockUserExists.value = true;
  mockCreateSyncPlan.mockResolvedValueOnce({ ...createNonEmptyPlan(), generation: 'other', checkpoint: 'two' });
  mockCreateSyncPlan.mockResolvedValueOnce(createNonEmptyPlan());
  await store.sync();
  await store.sync();
  expect(store.stateData).toMatchObject({ generation: 'gen', checkpoint: 'one' });
  expect(mockEnqueuePlanOperations).not.toHaveBeenCalled();
});

test('sync warns about an unavailable snapshot without failing file sync or blocking its path', async () => {
  const { useSyncStore } = await import('./sync');
  const store = useSyncStore();
  const conflicts = [{ id: 'a'.repeat(64), path: '/test.org' }];
  mockCreateSyncPlan.mockResolvedValue({ ...createEmptyPlan(), conflicts, generation: 'g', checkpoint: 'next' });
  mockIsPlanEmpty.mockReturnValue(true);
  getSnapshot.mockRejectedValue(new Error('offline'));
  await store.createPlan();
  expect(getSnapshot).not.toHaveBeenCalled();
  await store.sync();
  expect(getSnapshot).toHaveBeenCalledOnce();
  expect(mockNotify).toHaveBeenCalledWith(expect.objectContaining({ id: 'sync-replication-failed' }));
  expect(store.stateData?.checkpoint).toBe('next');
  expect(store.stateData?.files).toEqual({});
});

test('sync hashes the whole vault until a full pass succeeds, then trusts unchanged stats', async () => {
  const { useSyncStore } = await import('./sync');
  const store = useSyncStore();
  const reuse = () => mockCreateSyncPlan.mock.calls.map(([params]) => params.reuseVerifiedHashes);
  mockCreateSyncPlan.mockImplementation(async () => createNonEmptyPlan());
  mockIsPlanEmpty.mockReturnValue(false);
  mockEnqueuePlanOperations.mockRejectedValueOnce(new Error('queue failed'));

  await store.sync();
  await store.sync();
  await store.sync();

  expect(reuse()).toEqual([false, false, true]);
  await store.reset();
  await store.sync();
  expect(reuse().at(-1)).toBe(false);
});

test('sync rehashes after the interval expires and on a stale replan', async () => {
  const { FULL_VERIFICATION_INTERVAL_MS } = await vi.importActual<{ FULL_VERIFICATION_INTERVAL_MS: number }>(
    'orgnote-api',
  );
  vi.useFakeTimers();
  const { useSyncStore } = await import('./sync');
  const store = useSyncStore();
  const reuse = () => mockCreateSyncPlan.mock.calls.map(([params]) => params.reuseVerifiedHashes);
  mockCreateSyncPlan.mockImplementation(async () => createNonEmptyPlan());
  mockIsPlanEmpty.mockReturnValue(false);

  await store.sync();
  await store.sync();
  vi.advanceTimersByTime(FULL_VERIFICATION_INTERVAL_MS);
  await store.sync();
  const stale = Object.assign(new Error(), { name: 'SyncReplanError' });
  mockEnqueuePlanOperations.mockRejectedValueOnce(new Error('Task failed', { cause: stale }));
  await store.sync();
  vi.useRealTimers();

  expect(reuse()).toEqual([false, true, false, true, false]);
});

test('sync forces a full pass on request even inside the trust window, until one succeeds', async () => {
  vi.useFakeTimers();
  const { useSyncStore } = await import('./sync');
  const store = useSyncStore();
  const reuse = () => mockCreateSyncPlan.mock.calls.map(([params]) => params.reuseVerifiedHashes);
  mockCreateSyncPlan.mockImplementation(async () => createNonEmptyPlan());
  mockIsPlanEmpty.mockReturnValue(false);

  await store.sync();
  vi.advanceTimersByTime(10_000);
  store.requestFullVerification();
  mockEnqueuePlanOperations.mockRejectedValueOnce(new Error('queue failed'));
  await store.sync();
  await store.sync();
  await store.sync();
  vi.useRealTimers();

  expect(reuse()).toEqual([false, false, false, true]);
});

test('sync keeps a full-pass request made while an older full pass is still transferring', async () => {
  const { useSyncStore } = await import('./sync');
  const store = useSyncStore();
  const reuse = () => mockCreateSyncPlan.mock.calls.map(([params]) => params.reuseVerifiedHashes);
  mockCreateSyncPlan.mockImplementation(async () => createNonEmptyPlan());
  mockIsPlanEmpty.mockReturnValue(false);
  let release!: () => void;
  mockEnqueuePlanOperations.mockImplementationOnce(
    () => new Promise<void>((resolve) => (release = resolve)),
  );

  const first = store.sync();
  await vi.waitFor(() => expect(mockEnqueuePlanOperations).toHaveBeenCalledTimes(1));
  store.requestFullVerification();
  const second = store.sync();
  release();
  await Promise.all([first, second]);

  expect(reuse()).toEqual([false, false]);
});

test('sync combines watched paths queued during a transfer without narrowing a full request', async () => {
  const { useSyncStore } = await import('./sync');
  const store = useSyncStore();
  mockCreateSyncPlan.mockImplementation(async () => createNonEmptyPlan());
  mockIsPlanEmpty.mockReturnValue(false);
  const transfer = Promise.withResolvers<void>();
  mockEnqueuePlanOperations.mockReturnValueOnce(transfer.promise);
  const first = store.sync();
  await vi.waitFor(() => expect(mockEnqueuePlanOperations).toHaveBeenCalledOnce());
  const pending = [store.sync(['/a']), store.sync(['/a', '/b'])];
  transfer.resolve();
  await Promise.all([first, ...pending]);
  expect(mockCreateSyncPlan.mock.calls[1]![0].changedPaths).toEqual(['/a', '/b']);
  await Promise.all([store.sync(['/a']), store.sync(), store.sync(['/b'])]);
  expect(mockCreateSyncPlan.mock.calls.at(-1)![0]).toMatchObject({
    changedPaths: undefined, reuseVerifiedHashes: false,
  });
});

test('sync rechecks all files after a watched edit could not be planned', async () => {
  const { useSyncStore } = await import('./sync');
  const store = useSyncStore();
  mockCreateSyncPlan.mockImplementation(async () => createNonEmptyPlan());
  mockIsPlanEmpty.mockReturnValue(false);
  await store.sync();
  mockCreateSyncPlan.mockRejectedValueOnce(new Error('listing failed'));
  await store.sync(['/a']);
  await store.sync(['/b']);
  expect(mockCreateSyncPlan.mock.calls.at(-1)![0].reuseVerifiedHashes).toBe(false);
});
