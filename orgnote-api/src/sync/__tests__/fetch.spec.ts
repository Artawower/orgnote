import { expect, test, vi } from 'vitest';
import {
  fetchRemoteChanges,
  InvalidSyncChangesResponseError,
  type InvalidSyncChangesResponseReason,
  SyncProtocolError,
  SyncReviewRequiredError,
} from '../index';
import { InvalidSyncResponseError } from '../invalid-response-error';
import type { SyncApi } from '../types';

const validChange = {
  id: '1',
  path: '/a.org',
  version: 1,
  deleted: false,
  updatedAt: '2024-01-01T00:00:00Z',
  contentHash: 'hash-1',
};

const createApi = (data: unknown): SyncApi =>
  ({
    syncChangesGet: async () => data,
  }) as unknown as SyncApi;

const createSyncResponse = (data: unknown): unknown => ({ data: { data } });

const expectInvalidSyncResponse = async (
  data: unknown,
  reason: InvalidSyncChangesResponseReason
): Promise<void> => {
  await expect(
    fetchRemoteChanges(createApi(createSyncResponse(data)))
  ).rejects.toMatchObject({
    name: 'InvalidSyncChangesResponseError',
    details: {
      operation: 'syncChangesGet',
      reason,
      responseKind: 'json-object',
      topLevelKeys: ['data'],
    },
  });
};

test('InvalidSyncChangesResponseError exposes common sync response contract', () => {
  const error = new InvalidSyncChangesResponseError({
    operation: 'syncChangesGet',
    reason: 'missing_data',
    responseKind: 'json-object',
    topLevelKeys: [],
    dataKeys: [],
  });

  expect(error).toBeInstanceOf(InvalidSyncResponseError);
});

test('fetchRemoteChanges maps contentHash from API changes', async () => {
  const api = createApi(
    createSyncResponse({
      changes: [validChange],
      hasMore: false,
      serverTime: '2024-01-01T00:00:00Z',
    })
  );

  const result = await fetchRemoteChanges(api);

  expect(result.files).toHaveLength(1);
  expect(result.files[0].contentHash).toBe('hash-1');
});

test('fetchRemoteChanges reports invalid HTML response diagnostics', async () => {
  const api = createApi({
    status: 200,
    headers: { 'content-type': 'text/html; charset=utf-8' },
    data: '<!doctype html><a href="https://example.com/user@example.com">app</a>',
  });

  await expect(fetchRemoteChanges(api)).rejects.toMatchObject({
    name: 'InvalidSyncChangesResponseError',
    details: {
      operation: 'syncChangesGet',
      reason: 'missing_data',
      responseKind: 'html',
      status: 200,
      contentType: 'text/html; charset=utf-8',
      topLevelKeys: [],
      dataKeys: [],
    },
  });
});

test('fetchRemoteChanges rejects response without changes', async () => {
  await expectInvalidSyncResponse(
    {
      hasMore: false,
      serverTime: '2024-01-01T00:00:00Z',
    },
    'missing_changes'
  );
});

test('fetchRemoteChanges rejects paginated response without cursor', async () => {
  await expectInvalidSyncResponse(
    {
      changes: [validChange],
      hasMore: true,
      serverTime: '2024-01-01T00:00:00Z',
    },
    'missing_cursor'
  );
});

test.each([
  { version: 0 },
  { version: 1.5 },
  { path: 'a.org' },
  { deleted: 'false' },
])('fetchRemoteChanges rejects invalid change metadata %j', async (fields) => {
  await expectInvalidSyncResponse(
    {
      changes: [{ ...validChange, ...fields }],
      hasMore: false,
      serverTime: validChange.updatedAt,
    },
    'invalid_change'
  );
});

const page = (serverTime: string, cursor?: string) =>
  createSyncResponse({
    changes: [validChange],
    hasMore: Boolean(cursor),
    cursor,
    serverTime,
  });

test('fetchRemoteChanges pins the first checkpoint across pages', async () => {
  const start = validChange.updatedAt;
  const get = vi
    .fn()
    .mockResolvedValueOnce(page(start, 'next'))
    .mockResolvedValueOnce(page('2024-01-01T00:01:00Z'));
  const result = await fetchRemoteChanges({ syncChangesGet: get }, start);
  expect(result.serverTime).toBe(start);
  expect(result.files).toHaveLength(2);
  expect(get).toHaveBeenLastCalledWith(Date.parse(start), 100, 'next');
});

test('fetchRemoteChanges rejects a cursor cycle instead of acknowledging partial results', async () => {
  const get = vi
    .fn()
    .mockResolvedValueOnce(page(validChange.updatedAt, 'A'))
    .mockResolvedValueOnce(page(validChange.updatedAt, 'B'))
    .mockResolvedValueOnce(page(validChange.updatedAt, 'A'));
  const result = fetchRemoteChanges({ syncChangesGet: get });
  await expect(result).rejects.toThrow(SyncProtocolError);
  await expect(result).rejects.toThrow('cursor repeated');
  expect(get).toHaveBeenCalledTimes(3);
});

const position = { checkpoint: 'next-bound', generation: 'epoch-1' };
const v2Page = (cursor?: string, fields: object = position) =>
  createSyncResponse({
    changes: [validChange],
    serverTime: validChange.updatedAt,
    hasMore: Boolean(cursor),
    cursor,
    ...fields,
  });

test('fetchRemoteChanges keeps the saved checkpoint separate from page cursors', async () => {
  const get = vi
    .fn()
    .mockResolvedValueOnce(v2Page('page-2'))
    .mockResolvedValueOnce(v2Page());
  const result = await fetchRemoteChanges(
    { syncChangesGet: get },
    {
      ...position,
      checkpoint: 'prior',
      legacySince: validChange.updatedAt,
    }
  );
  const headers = { 'X-Sync-Protocol': '2', 'X-Sync-Checkpoint': 'prior' };
  expect(get.mock.calls).toEqual([
    [undefined, 100, undefined, { headers }],
    [undefined, 100, 'page-2', { headers }],
  ]);
  expect(result).toMatchObject(position);
  expect(result.files).toHaveLength(2);
  expect(result).not.toHaveProperty('cursor');
});

test.each([
  { generation: 'epoch' },
  { checkpoint: 'bound' },
  { ...position, checkpoint: '' },
  { ...position, generation: ' ' },
  { ...position, generation: 2 },
  { ...position, checkpoint: 'bad\r\nheader' },
  { ...position, checkpoint: null },
  { ...position, reviewRequired: 'false' },
])(
  'fetchRemoteChanges rejects invalid checkpoint metadata %j',
  async (fields) => {
    await expectInvalidSyncResponse(
      {
        changes: [],
        hasMore: false,
        serverTime: validChange.updatedAt,
        ...fields,
      },
      'invalid_checkpoint'
    );
  }
);

test.each([
  {},
  { ...position, generation: 'other' },
  { ...position, checkpoint: 'other' },
])('fetchRemoteChanges rejects changed page metadata %j', async (fields) => {
  const get = vi
    .fn()
    .mockResolvedValueOnce(v2Page('next'))
    .mockResolvedValueOnce(v2Page(undefined, fields));
  await expect(fetchRemoteChanges({ syncChangesGet: get })).rejects.toThrow(
    SyncReviewRequiredError
  );
});

test('fetchRemoteChanges refuses a legacy downgrade even during a full scan', async () => {
  const get = vi.fn().mockResolvedValue(page(validChange.updatedAt));
  await expect(
    fetchRemoteChanges({ syncChangesGet: get }, { ...position, full: true })
  ).rejects.toThrow(SyncReviewRequiredError);
  expect(get).toHaveBeenCalledTimes(1);
});

test('fetchRemoteChanges stops on a stale checkpoint without retry or rebind', async () => {
  const get = vi.fn().mockRejectedValue({ response: { status: 409 } });
  await expect(
    fetchRemoteChanges({ syncChangesGet: get }, position)
  ).rejects.toThrow(SyncReviewRequiredError);
  expect(get).toHaveBeenCalledTimes(1);
});

test.each([
  { checkpoint: 'prior' },
  { generation: '' },
  { generation: 'epoch', checkpoint: 'bad\r\nheader' },
])(
  'fetchRemoteChanges rejects invalid saved position %j before requesting changes',
  async (options) => {
    const get = vi.fn();
    await expect(
      fetchRemoteChanges({ syncChangesGet: get }, options)
    ).rejects.toThrow(SyncReviewRequiredError);
    expect(get).not.toHaveBeenCalled();
  }
);

test('fetchRemoteChanges accepts a pinned generation before the first checkpoint', async () => {
  const get = vi.fn().mockResolvedValue(v2Page());
  await fetchRemoteChanges(
    { syncChangesGet: get },
    { generation: position.generation }
  );
  expect(get).toHaveBeenCalledWith(undefined, 100, undefined, {
    headers: { 'X-Sync-Protocol': '2' },
  });
});

test('fetchRemoteChanges never follows the durable checkpoint as a page cursor', async () => {
  const get = vi.fn().mockResolvedValue(v2Page(position.checkpoint));
  await expect(
    fetchRemoteChanges({ syncChangesGet: get })
  ).rejects.toMatchObject({
    details: { reason: 'missing_cursor' },
  });
  expect(get).toHaveBeenCalledTimes(1);
});

test('fetchRemoteChanges rejects a protocol switch after a legacy first page', async () => {
  const get = vi
    .fn()
    .mockResolvedValueOnce(page(validChange.updatedAt, 'second'))
    .mockResolvedValueOnce(v2Page());
  await expect(fetchRemoteChanges({ syncChangesGet: get })).rejects.toThrow(
    SyncReviewRequiredError
  );
});

test('fetchRemoteChanges rejects a resolved 409 with the same typed position error', async () => {
  const request = fetchRemoteChanges(createApi({ status: 409 }), position);
  await expect(request).rejects.toBeInstanceOf(SyncReviewRequiredError);
  await expect(request).rejects.toMatchObject({ reason: 'position' });
});

test('fetchRemoteChanges rejects ambiguous conflict references and legacy conflict feeds', async () => {
  const page = {
    serverTime: validChange.updatedAt,
    changes: [],
    hasMore: false,
  };
  const ref = { id: 'a'.repeat(64), path: '/note.org' };
  await expectInvalidSyncResponse(
    { ...page, conflicts: [ref] },
    'invalid_change'
  );
  const v2 = { ...page, generation: 'g', checkpoint: 'c' };
  for (const conflicts of [
    [ref, ref],
    [{ ...ref, path: '/../bad' }],
    [{ ...ref, id: 'bad' }],
  ])
    await expectInvalidSyncResponse({ ...v2, conflicts }, 'invalid_change');
});
