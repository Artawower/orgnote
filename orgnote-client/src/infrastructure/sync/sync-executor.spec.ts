import { expect, test, vi } from 'vitest';
import { hashContent, SyncReviewRequiredError, type LocalFile, type RemoteFile } from 'orgnote-api';
import { createSyncExecutor } from './sync-executor';

const mocks = vi.hoisted(() => ({
  syncFilesPut: vi.fn(async () => ({
    data: {
      data: {
        version: 2,
      },
    },
  })),
  syncFilesGet: vi.fn(),
  syncFilesDelete: vi.fn(async () => ({ data: { data: { version: 9 } } })),
}));

vi.mock('src/boot/axios', () => ({
  sdk: {
    sync: {
      syncFilesPut: mocks.syncFilesPut,
      syncFilesGet: mocks.syncFilesGet,
      syncFilesDelete: mocks.syncFilesDelete,
    },
  },
}));

const createLocalFile = (): LocalFile => ({
  path: '/agenda/inbox.org',
  mtime: 1,
  size: 3,
  contentHash: 'stale-plan-hash',
});

const createRemoteFile = (): RemoteFile => ({
  path: '/.orgnote/config.toml',
  version: 2,
  deleted: false,
  updatedAt: '2024-01-01T00:00:00Z',
});

const createDownloadResponse = async (content: Uint8Array, hasContentHash = true) => ({
  data: content.buffer,
  status: 200,
  headers: {
    'x-file-version': '2',
    'content-type': 'application/octet-stream',
    ...(hasContentHash ? { 'x-content-hash': await hashContent(content) } : {}),
  },
});

test('createSyncExecutor upload sends hash for the uploaded bytes', async () => {
  const content = new TextEncoder().encode('abc');
  const executor = createSyncExecutor();

  await executor.upload(
    { ...createLocalFile(), content, contentHash: await hashContent(content) },
    1,
  );

  expect(mocks.syncFilesPut).toHaveBeenCalledWith(
    '/agenda/inbox.org',
    expect.any(File),
    'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
    1,
    undefined,
  );
});

test('createSyncExecutor fetchContent returns bytes without writing the file', async () => {
  const content = new TextEncoder().encode('remote');
  mocks.syncFilesGet.mockResolvedValue(await createDownloadResponse(content));
  const executor = createSyncExecutor();

  const result = await executor.fetchContent?.(createRemoteFile());

  expect(result).toEqual(content);
});

test('createSyncExecutor rejects response without content hash before writing locally', async () => {
  const content = new TextEncoder().encode(
    '<!doctype html><html><head><title>orgnote</title></head></html>',
  );
  mocks.syncFilesGet.mockResolvedValue(await createDownloadResponse(content, false));
  const executor = createSyncExecutor();

  await expect(executor.fetchContent(createRemoteFile())).rejects.toMatchObject({
    name: 'InvalidSyncFileResponseError',
  });
});

test('createSyncExecutor returns successful remote deletion result', async () => {
  const executor = createSyncExecutor();

  const result = await executor.deleteRemote('/notes/deleted.org', 8);

  expect(result).toEqual({ status: 'ok', version: 9 });
  expect(mocks.syncFilesDelete).toHaveBeenCalledWith('/notes/deleted.org', 8, undefined);
});

test('createSyncExecutor returns current server version after delete conflict', async () => {
  const conflict = Object.assign(new Error('Version mismatch'), {
    isAxiosError: true,
    response: { status: 409, data: { serverVersion: 9 } },
  });
  mocks.syncFilesDelete.mockRejectedValueOnce(conflict);
  const executor = createSyncExecutor();

  const result = await executor.deleteRemote('/notes/deleted.org', 8);

  expect(result).toEqual({ status: 'conflict', serverVersion: 9 });
});


test('createSyncExecutor binds all writes including merge retries to the same generation', async () => {
  const executor = createSyncExecutor('gen');
  const options = { headers: { 'X-Sync-Generation': 'gen' } };
  const file = { ...createLocalFile(), content: new Uint8Array(), contentHash: 'hash' };
  for (const version of [1, 2]) {
    await executor.upload(file, version);
    expect(mocks.syncFilesPut).toHaveBeenLastCalledWith(file.path, expect.any(File), 'hash', version, options);
  }
  await executor.deleteRemote(file.path, 3);
  expect(mocks.syncFilesDelete).toHaveBeenLastCalledWith(file.path, 3, options);
});

test('createSyncExecutor does not replan a generation rejection as a version race', async () => {
  mocks.syncFilesDelete.mockRejectedValueOnce(Object.assign(new Error(), {
    isAxiosError: true, response: { status: 409, data: {} },
  }));
  await expect(createSyncExecutor('old').deleteRemote('/file', 1)).rejects.toThrow(SyncReviewRequiredError);
});
