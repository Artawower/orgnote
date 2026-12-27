import { expect, test, vi } from 'vitest';
import { hashContent, SyncReviewRequiredError, type RemoteFile } from 'orgnote-api';
import { createExecutor } from './sync.js';
import type { Api } from './sdk.js';

const remoteFile: RemoteFile = {
  path: '/.orgnote/config.toml',
  version: 2,
  deleted: false,
  updatedAt: '2024-01-01T00:00:00Z',
};

const createDownloadResponse = async (
  content: Uint8Array,
  hasContentHash = true
) => ({
  data: content.buffer,
  status: 200,
  headers: {
    'x-file-version': '2',
    'content-type': 'application/octet-stream',
    ...(hasContentHash ? { 'x-content-hash': await hashContent(content) } : {}),
  },
});

test('createExecutor fetchContent reads remote bytes without writing locally', async () => {
  const content = new TextEncoder().encode('remote');
  const response = await createDownloadResponse(content);
  const downloadFile = vi.fn(async () => response);
  const api = { sync: { downloadFile } } as unknown as Api;
  const executor = createExecutor(api);

  const result = await executor.fetchContent(remoteFile);

  expect(result).toEqual(content);
  expect(downloadFile).toHaveBeenCalledWith(remoteFile.path);
});

test('createExecutor returns successful remote deletion result', async () => {
  const deleteFile = vi.fn(async () => ({ data: { data: { version: 9 } } }));
  const api = { sync: { deleteFile } } as unknown as Api;
  const executor = createExecutor(api);

  const result = await executor.deleteRemote('/notes/deleted.org', 8);

  expect(result).toEqual({ status: 'ok', version: 9 });
  expect(deleteFile).toHaveBeenCalledWith('/notes/deleted.org', 8, undefined);
});

test('createExecutor returns current server version after delete conflict', async () => {
  const conflict = Object.assign(new Error('Version mismatch'), {
    isAxiosError: true,
    response: { status: 409, data: { serverVersion: 9 } },
  });
  const deleteFile = vi.fn(async () => Promise.reject(conflict));
  const api = { sync: { deleteFile } } as unknown as Api;
  const executor = createExecutor(api);

  const result = await executor.deleteRemote('/notes/deleted.org', 8);

  expect(result).toEqual({ status: 'conflict', serverVersion: 9 });
});

test('createExecutor rejects response without content hash before writing locally', async () => {
  const content = new TextEncoder().encode(
    '<!doctype html><html><head><title>orgnote</title></head></html>'
  );
  const response = await createDownloadResponse(content, false);
  const downloadFile = vi.fn(async () => response);
  const api = { sync: { downloadFile } } as unknown as Api;
  const executor = createExecutor(api);

  await expect(executor.fetchContent(remoteFile)).rejects.toMatchObject({
    name: 'InvalidSyncFileResponseError',
  });
});

test('createExecutor distinguishes rejected writes from file version conflicts', async () => {
  const rejected = Object.assign(new Error(), {
    isAxiosError: true,
    response: { status: 409, data: {} },
  });
  const deleteFile = vi.fn().mockRejectedValue(rejected);
  const executor = createExecutor({ sync: { deleteFile } } as unknown as Api);
  await expect(executor.deleteRemote('/a.org', 1)).rejects.toThrow(SyncReviewRequiredError);
});

test('createExecutor prepares the Org parser for a conflicting upload', async () => {
  const { isParserReady } = await import('orgnote-api/parser');
  const uploadFile = vi.fn().mockRejectedValue(Object.assign(new TypeError('version mismatch'), {
    isAxiosError: true,
    response: { status: 409, data: { serverVersion: 2 } },
  }));
  const executor = createExecutor({ sync: { uploadFile } } as unknown as Api);
  const content = new TextEncoder().encode('* Example');
  const file = { path: '/a.org', size: content.length, mtime: 1, content, contentHash: await hashContent(content) };
  expect(await executor.upload(file, 1)).toMatchObject({ status: 'conflict' });
  expect(isParserReady()).toBe(true);
});
