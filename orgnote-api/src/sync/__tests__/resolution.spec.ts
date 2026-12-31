import axios, { AxiosError } from 'axios';
import { expect, test, vi } from 'vitest';
import { makeRecord, preserveConflict } from '../operations/pin-conflict';
import { inspectConflict } from '../resolution/review';
import { resolveConflict } from '../resolution/resolve';
import { settleIdenticalConflicts } from '../resolution/settle';
import { recoverConflicts } from '../conflict-store';
import { SyncConflictError, SyncReplanError } from '../guard';
import {
  bytes,
  hash,
  path,
  remoteFile,
  createContext,
} from '../operations/__tests__/fixtures';

const response = async (text: string, version = 2) => ({
  status: 200,
  data: bytes(text),
  headers: { 'x-content-hash': await hash(text), 'x-file-version': version },
});
const setup = async (local = 'local', remote = 'remote', history = true) => {
  const ctx = { ...createContext(), api: axios.create() };
  if (history) ctx.state.pinGeneration('first');
  await ctx.track('base\n');
  const file = await remoteFile(remote, (await ctx.save(local)).contentHash);
  await expect(preserveConflict(file, bytes(remote), ctx)).rejects.toThrow(
    SyncConflictError
  );
  const id = (await ctx.conflicts.list())[0]!.id;
  const head = await response(remote);
  const get = vi
    .spyOn(ctx.api, 'get')
    .mockImplementation(async (url) =>
      url.endsWith('/decision') ? { status: 204 } : head
    );
  const post = vi
    .spyOn(ctx.api, 'post')
    .mockImplementation(async (_url, _body, config) => ({
      status: 200,
      data: {
        path,
        expected: 2,
        version:
          (config?.params as { outcome: string }).outcome === file.contentHash
            ? 2
            : 3,
        hash: (config?.params as { outcome: string }).outcome,
      },
    }));
  const review = await inspectConflict(ctx, id);
  return {
    ctx,
    id,
    get,
    post,
    review,
    request: { id, token: review.token, choice: 'remote' as const },
  };
};

test('resolveConflict accepts the remote side without publishing another revision or requiring pin quota', async () => {
  const { ctx, request } = await setup();
  const put = vi.spyOn(ctx.api, 'put');
  await resolveConflict(ctx, request);
  expect(put).not.toHaveBeenCalled();
  expect(await ctx.fs.readFile(path)).toBe('remote');
  expect(await ctx.state.getFile(path)).toMatchObject({
    status: 'synced',
    version: 2,
    contentHash: await hash('remote'),
  });
  expect((await ctx.conflicts.read(request.id)).manifest.status).toBe(
    'resolved'
  );
});

test('resolveConflict only offers keep both for verified independent appends', async () => {
  const { ctx, request, review } = await setup('base\n* A\n', 'base\n* B\n');
  expect(review.both).toEqual(bytes('base\n* A\n* B\n'));
  await resolveConflict(ctx, { ...request, choice: 'both' });
  expect(await ctx.fs.readFile(path)).toBe('base\n* A\n* B\n');
  expect((await setup('base\na', 'base\nab')).review.both).toBeUndefined();
});

test('resolveConflict refuses an edit after inspect, a dirty buffer, an old account and a stale version', async () => {
  const { ctx, post, request, get } = await setup();
  await ctx.save('later');
  await expect(resolveConflict(ctx, request)).rejects.toThrow(SyncReplanError);
  await ctx.save('local');
  await expect(
    resolveConflict({ ...ctx, isDirtyFile: () => true }, request)
  ).rejects.toThrow(SyncReplanError);
  await expect(
    resolveConflict({ ...ctx, isCurrent: () => false }, request)
  ).rejects.toThrow(SyncReplanError);
  get
    .mockResolvedValueOnce({ status: 204 })
    .mockResolvedValueOnce(await response('new', 3));
  await expect(resolveConflict(ctx, request)).rejects.toThrow(SyncReplanError);
  expect(post).not.toHaveBeenCalled();
  expect(ctx.fs.writeFile).not.toHaveBeenCalled();
});

test('resolveConflict rejects a losing device and a mismatched receipt without staging its draft', async () => {
  const { ctx, post, request } = await setup();
  const manual = {
    ...request,
    choice: 'manual' as const,
    draft: bytes('draft'),
  };
  post.mockResolvedValueOnce({ status: 409 });
  await expect(resolveConflict(ctx, manual)).rejects.toThrow(SyncReplanError);
  post.mockResolvedValueOnce({
    status: 200,
    data: { path, version: 3, expected: 2, hash: await hash('other') },
  });
  await expect(resolveConflict(ctx, manual)).rejects.toThrow(SyncReplanError);
  expect(manual.draft).toEqual(bytes('draft'));
  expect(await ctx.fs.readFile(path)).toBe('local');
  expect((await ctx.conflicts.list())[0]!.status).toBe('open');
});

test('inspectConflict reopens immutable snapshots offline without granting write permission', async () => {
  const { ctx, get, id, post, request } = await setup();
  get.mockRejectedValue(new AxiosError('no network', 'ERR_NETWORK'));
  expect(await inspectConflict(ctx, id)).toMatchObject({
    offline: true,
    token: '',
    local: bytes('local'),
    remote: bytes('remote'),
  });
  await expect(resolveConflict(ctx, request)).rejects.toThrow(SyncReplanError);
  expect(post).not.toHaveBeenCalled();
});

test('resolveConflict adopts the winner after a lost reply only after a fresh review', async () => {
  const { ctx, get, post, request, id } = await setup();
  post.mockRejectedValueOnce(new Error('lost'));
  await expect(
    resolveConflict(ctx, {
      ...request,
      choice: 'manual',
      draft: bytes('draft'),
    })
  ).rejects.toThrow('lost');
  const decision = {
    status: 200,
    data: { path, version: 3, expected: 2, hash: await hash('draft') },
  };
  get.mockImplementation(async (url) =>
    url.endsWith('/decision') ? decision : response('draft', 3)
  );
  await expect(resolveConflict(ctx, request)).rejects.toThrow(SyncReplanError);
  const review = await inspectConflict(ctx, id);
  await resolveConflict(ctx, { ...request, token: review.token });
  expect(await ctx.fs.readFile(path)).toBe('draft');
  expect(post).toHaveBeenCalledOnce();
});

test('recoverConflicts finishes a failed close after durable confirmation', async () => {
  const { ctx, request } = await setup();
  vi.spyOn(ctx.conflicts, 'close').mockRejectedValueOnce(new Error('crash'));
  await expect(resolveConflict(ctx, request)).rejects.toThrow('crash');
  await recoverConflicts(ctx.state, ctx.conflicts);
  expect((await ctx.state.getFile(path))?.status).toBe('synced');
  expect((await ctx.conflicts.list())[0]!.status).toBe('resolved');
});

test('resolveConflict excludes binary drafts and uses legacy conditional writes without history', async () => {
  const { ctx, request } = await setup('a\0b', 'other', false);
  await expect(
    resolveConflict(ctx, {
      ...request,
      choice: 'manual',
      draft: bytes('draft'),
    })
  ).rejects.toThrow(SyncReplanError);
  ctx.executor.upload.mockResolvedValue({ status: 'ok', version: 3 });
  await resolveConflict(ctx, { ...request, choice: 'local' });
  expect(ctx.executor.upload).toHaveBeenCalledWith(
    expect.objectContaining({ content: bytes('a\0b') }),
    2
  );
});

test('inspectConflict pins edits made after another device already resolved the conflict', async () => {
  const { ctx, get, id } = await setup();
  const decision = {
    status: 200,
    data: { path, version: 3, expected: 2, hash: await hash('winner') },
  };
  get.mockImplementation(async (url) =>
    url.endsWith('/decision') ? decision : response('winner', 3)
  );
  await ctx.save('later');
  const next = await inspectConflict(ctx, id);
  expect(next.id).not.toBe(id);
  expect(next.decided).toBe(false);
  expect(await ctx.savedSide(next.id, 'local')).toBe('later');
  expect(await ctx.fs.readFile(path)).toBe('later');
  expect((await ctx.conflicts.read(id)).manifest.status).toBe('resolved');
});

test('resolveConflict distinguishes confirmed absence from a missing blob before creating a file', async () => {
  const ctx = { ...createContext(), api: axios.create() };
  ctx.state.pinGeneration('first');
  const { contentHash: localHash } = await ctx.save('new');
  const file = {
    path,
    localHash,
    version: 0,
    deleted: false,
    updatedAt: '',
    intent: 'unknown-lineage' as const,
  };
  await expect(preserveConflict(file, undefined, ctx)).rejects.toThrow(
    SyncConflictError
  );
  const id = (await ctx.conflicts.list())[0]!.id;
  let message = 'blob missing';
  vi.spyOn(ctx.api, 'get').mockImplementation(async (url) =>
    url.endsWith('/decision')
      ? { status: 204 }
      : { status: 404, data: bytes(JSON.stringify({ message, data: null })) }
  );
  await expect(inspectConflict(ctx, id)).rejects.toThrow();
  message = 'file not found';
  const { token } = await inspectConflict(ctx, id);
  vi.spyOn(ctx.api, 'post').mockResolvedValue({
    status: 200,
    data: { path, expected: 0, version: 1, hash: localHash },
  });
  await resolveConflict(ctx, { id, token, choice: 'local' });
  expect((await ctx.state.getFile(path))?.version).toBe(1);
});

const serverHolds = async (
  ctx: Awaited<ReturnType<typeof setup>>['ctx'],
  get: Awaited<ReturnType<typeof setup>>['get'],
  text: string
) => {
  const head = await response(text, 3);
  get.mockImplementation(async (url) =>
    url.endsWith('/decision') ? { status: 204 } : head
  );
  return ctx;
};

test('settleIdenticalConflicts resolves a conflict once the server holds the local bytes, through the server decision', async () => {
  const { ctx, id, get, post } = await setup();
  await serverHolds(ctx, get, 'local');
  post.mockImplementation(async (_url, _body, config) => ({
    status: 200,
    data: {
      path,
      expected: 3,
      version: 3,
      hash: (config?.params as { outcome: string }).outcome,
    },
  }));

  expect(await settleIdenticalConflicts(ctx)).toEqual({
    settled: 1,
    failed: 0,
  });

  expect(post).toHaveBeenCalledWith(
    '/sync/conflicts/resolve',
    expect.anything(),
    expect.objectContaining({
      params: expect.objectContaining({
        id,
        version: 3,
        outcome: await hash('local'),
      }),
    })
  );
  expect((await ctx.conflicts.read(id)).manifest.status).toBe('resolved');
  expect(await ctx.state.getFile(path)).toMatchObject({
    status: 'synced',
    version: 3,
    contentHash: await hash('local'),
  });
});

test('settleIdenticalConflicts leaves a conflict open while the sides differ', async () => {
  const { ctx, id, post } = await setup();

  expect(await settleIdenticalConflicts(ctx)).toEqual({
    settled: 0,
    failed: 0,
  });

  expect(post).not.toHaveBeenCalled();
  expect((await ctx.conflicts.read(id)).manifest.status).toBe('open');
});

test('settleIdenticalConflicts reports a failed resolution and keeps the conflict open', async () => {
  const { ctx, id, get, post } = await setup();
  await serverHolds(ctx, get, 'local');
  post.mockResolvedValue({ status: 409, data: {} });

  expect(await settleIdenticalConflicts(ctx)).toEqual({
    settled: 0,
    failed: 1,
  });
  expect((await ctx.conflicts.read(id)).manifest.status).toBe('open');
});

test('settleIdenticalConflicts leaves a legacy conflict without a generation for manual review', async () => {
  const { ctx, id, get, post } = await setup('local', 'remote', false);
  await serverHolds(ctx, get, 'local');

  expect(await settleIdenticalConflicts(ctx)).toEqual({
    settled: 0,
    failed: 0,
  });

  expect(post).not.toHaveBeenCalled();
  expect((await ctx.conflicts.read(id)).manifest.status).toBe('open');
});

test('settleIdenticalConflicts never pins a refreshed snapshot for a conflict decided elsewhere', async () => {
  const { ctx, id, get } = await setup();
  await ctx.save('later edit');
  get.mockImplementation(async (url) =>
    url.endsWith('/decision')
      ? {
          status: 200,
          data: { path, expected: 2, version: 3, hash: await hash('remote') },
        }
      : response('remote', 3)
  );

  expect(await settleIdenticalConflicts(ctx)).toEqual({
    settled: 0,
    failed: 0,
  });

  expect((await ctx.conflicts.list()).map((m) => m.id)).toEqual([id]);
  expect((await ctx.state.getFile(path))?.conflictId).toBe(id);
});

test('settleIdenticalConflicts stops at the first unreachable server instead of trying every conflict', async () => {
  const { ctx, get } = await setup();
  const second = await makeRecord(
    { ...(await remoteFile('other')), path: '/other.org' },
    { local: bytes('mine'), remote: bytes('other') },
    { binding: ctx.conflicts.binding, generation: 'first' }
  );
  await ctx.conflicts.pin(second);
  get.mockClear();
  get.mockRejectedValue(new AxiosError('offline'));

  expect(await settleIdenticalConflicts(ctx)).toEqual({
    settled: 0,
    failed: 0,
  });
  expect(get).toHaveBeenCalledTimes(1);
});

test('settleIdenticalConflicts never pairs the settled hash with an mtime the file changed under', async () => {
  const { ctx, get, post } = await setup();
  await serverHolds(ctx, get, 'local');
  post.mockImplementation(async (_url, _body, config) => ({
    status: 200,
    data: {
      path,
      expected: 3,
      version: 3,
      hash: (config?.params as { outcome: string }).outcome,
    },
  }));
  const fileInfo = ctx.fs.fileInfo.bind(ctx.fs);
  let tick = 100;
  vi.spyOn(ctx.fs, 'fileInfo').mockImplementation(async (p) => {
    const info = await fileInfo(p);
    return info && { ...info, mtime: (tick += 1) };
  });

  expect(await settleIdenticalConflicts(ctx)).toEqual({
    settled: 1,
    failed: 0,
  });

  expect((await ctx.state.getFile(path))?.mtime).toBe(0);
});

test('settleIdenticalConflicts does not contact the server for legacy conflicts', async () => {
  const { ctx, get } = await setup('local', 'remote', false);
  get.mockClear();

  await settleIdenticalConflicts(ctx);

  expect(get).not.toHaveBeenCalled();
});

test('inspectConflict exposes the verified common ancestor of an undecided review', async () => {
  const { review } = await setup();

  expect(review.base).toEqual(bytes('base\n'));
});

test('resolveConflict publishes a manual draft for a text file that auto-merge refuses', async () => {
  const name = '/.orgnote/extensions.toml';
  const ctx = { ...createContext(), api: axios.create() };
  ctx.state.pinGeneration('first');
  await ctx.track('a = 1\n', name);
  const saved = await ctx.save('a = 2\n', 1, name);
  const file = { ...(await remoteFile('a = 3\n', saved.contentHash)), path: name };
  await expect(preserveConflict(file, bytes('a = 3\n'), ctx)).rejects.toThrow(
    SyncConflictError
  );
  const id = (await ctx.conflicts.list())[0]!.id;
  const head = await response('a = 3\n');
  vi.spyOn(ctx.api, 'get').mockImplementation(async (url) =>
    url.endsWith('/decision') ? { status: 204 } : head
  );
  vi.spyOn(ctx.api, 'post').mockImplementation(async (_url, _body, config) => ({
    status: 200,
    data: {
      path: name,
      expected: 2,
      version: 3,
      hash: (config?.params as { outcome: string }).outcome,
    },
  }));

  const review = await inspectConflict(ctx, id);
  await resolveConflict(ctx, {
    id,
    token: review.token,
    choice: 'manual',
    draft: bytes('a = 4\n'),
  });

  expect(review.text).toBe(true);
  expect(await ctx.fs.readFile(name)).toBe('a = 4\n');
});
