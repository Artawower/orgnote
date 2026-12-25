import { expect, test, vi } from 'vitest';
import { exportSyncConflict } from './export-sync-conflict';

const mocks = vi.hoisted(() => ({
  getConflictStore: vi.fn(),
  open: vi.fn(),
  download: vi.fn(),
  notify: vi.fn(),
}));
vi.mock('src/boot/api', () => ({
  api: {
    core: {
      useSync: () => mocks,
      useCompletion: () => mocks,
      useNotifications: () => mocks,
    },
  },
}));
vi.mock('src/utils/download-text-file', () => ({ downloadBlob: mocks.download }));

test('exportSyncConflict exports only the surviving side and refuses a stale profile', async () => {
  const store = {
    binding: 'a',
    list: async () => [
      { path: '/test.org', id: 'abc', local: { hash: 'local' }, remote: 'deleted' },
    ],
    read: async () => ({ manifest: { path: '/test.org' }, local: new Uint8Array([0, 255]) }),
  };
  mocks.getConflictStore.mockResolvedValue(store);
  await exportSyncConflict();
  const { result } = mocks.open.mock.calls[0]![0].itemsGetter('test');
  expect(result).toHaveLength(1);
  await result[0].commandHandler();
  expect(mocks.download).toHaveBeenCalledWith(
    'test-abc-local.orgnote-conflict',
    expect.objectContaining({ size: 2 }),
  );
  mocks.getConflictStore.mockResolvedValue({ binding: 'b' });
  await result[0].commandHandler();
  expect(mocks.download).toHaveBeenCalledOnce();
  expect(mocks.notify).toHaveBeenCalledOnce();
});
