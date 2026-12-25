import axios from 'axios';
import { expect, test, vi } from 'vitest';
import { revisionReader } from '../revision';
import { hashContent } from '../utils/content-hash';
import { SyncReplanError } from '../guard';

const query = {
  path: '/fake.org',
  version: 2,
  generation: 'test',
  contentHash: 'unknown',
};

test('revisionReader requests the pinned path and version and rejects different content', async () => {
  const client = axios.create();
  const data = new Uint8Array([1]);
  const contentHash = await hashContent(data);
  const get = vi.spyOn(client, 'get').mockResolvedValue({
    status: 200,
    data,
    headers: { 'x-file-version': '2', 'x-content-hash': contentHash },
  });
  const read = revisionReader(client);
  expect(await read({ ...query, contentHash })).toEqual(data);
  expect(get).toHaveBeenCalledWith('/sync/history/download', {
    responseType: 'arraybuffer',
    params: { path: query.path, version: 2 },
    headers: { 'X-Sync-Generation': 'test' },
  });
  await expect(read(query)).rejects.toThrow(SyncReplanError);
});

test('revisionReader treats only unavailable revisions as missing', async () => {
  const client = axios.create();
  const offline = new Error('offline');
  vi.spyOn(client, 'get')
    .mockRejectedValueOnce(
      Object.assign(new Error(), {
        isAxiosError: true,
        response: { status: 404 },
      })
    )
    .mockRejectedValueOnce(offline);
  const read = revisionReader(client);
  expect(await read(query)).toBeUndefined();
  await expect(read(query)).rejects.toBe(offline);
});
