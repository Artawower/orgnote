import axios from 'axios';
import { recoverConflicts } from '../conflict-store';
import { expect, test, vi } from 'vitest';
import { replicateConflicts } from '../conflict-replication';
import { decodeConflict, encodeConflict } from '../conflict-wire';
import { preserveConflict } from '../operations/pin-conflict';
import {
  bytes,
  createContext,
  path,
  remoteFile,
} from '../operations/__tests__/fixtures';
import { SyncConflictError } from '../guard';
import { createPlan } from '../plan';
import { SyncReviewRequiredError } from '../review-required-error';

const generation = 'first';
const plan = (ids: string[] = []) => ({
  ...createPlan({
    localFiles: [],
    remoteFiles: [],
    deletedLocally: [],
    stateData: { files: {} },
    serverTime: '2026-01-01',
  }),
  generation,
  conflicts: ids.map((id) => ({ id, path })),
});

const device = (binding: string) => {
  const ctx = createContext();
  ctx.conflicts.binding = binding;
  ctx.state.pinGeneration(generation);
  return { ...ctx, api: axios.create() };
};

const offline = async () => {
  const origin = device('private-device');
  const local = await origin.save('local\n😸');
  const file = await remoteFile('other', local.contentHash);
  await expect(preserveConflict(file, bytes('other'), origin)).rejects.toThrow(
    SyncConflictError
  );
  const [manifest] = await origin.conflicts.list();
  return { origin, id: manifest!.id };
};

test('replicateConflicts retries an offline snapshot and converges without touching either note', async () => {
  const { origin, id } = await offline();
  const next = device('second');
  await next.save('unpublished third edit');
  const put = vi
    .spyOn(origin.api, 'put')
    .mockRejectedValueOnce(new Error('offline'))
    .mockResolvedValue({ status: 204 });
  expect((await replicateConflicts(plan(), origin)).failed).toBe(1);
  await replicateConflicts(plan(), origin);
  const payload = put.mock.calls[1]![1];
  if (!(payload instanceof ArrayBuffer))
    throw new Error('Expected binary packet');
  expect(new TextDecoder().decode(payload)).not.toContain(
    origin.conflicts.binding
  );
  const get = vi.spyOn(next.api, 'get').mockResolvedValue({ data: payload });
  await replicateConflicts(plan([id]), next);
  await replicateConflicts(plan([id]), next);
  await replicateConflicts(plan([id]), origin);
  expect(get).toHaveBeenCalledOnce();
  expect(put).toHaveBeenCalledTimes(2);
  expect(await next.conflicts.list()).toMatchObject([
    { binding: 'second', id },
  ]);
  expect(await next.savedSide(id, 'local')).toBe('local\n😸');
  expect(await next.savedSide(id, 'remote')).toBe('other');
  await recoverConflicts(next.state, next.conflicts);
  expect(await next.state.getFile(path)).toBeNull();
  const forward = vi.spyOn(next.api, 'put');
  await replicateConflicts(plan(), next);
  expect(forward).not.toHaveBeenCalled();
  expect(await next.fs.readFile(path)).toBe('unpublished third edit');
});

test('replicateConflicts never exports ignored files, stale profiles, or snapshots to legacy endpoints', async () => {
  const { origin } = await offline();
  const put = vi.spyOn(origin.api, 'put');
  await replicateConflicts({ ...plan(), conflicts: undefined }, origin);
  await replicateConflicts(plan(), { ...origin, ignorePatterns: ['note.org'] });
  await expect(
    replicateConflicts({ ...plan(), generation: 'reset' }, origin)
  ).rejects.toThrow(SyncReviewRequiredError);
  const isCurrent = vi
    .fn()
    .mockReturnValueOnce(true)
    .mockReturnValueOnce(true)
    .mockReturnValue(false);
  await expect(
    replicateConflicts(plan(), { ...origin, isCurrent })
  ).rejects.toThrow();
  expect(put).not.toHaveBeenCalled();
});

test('replicateConflicts rejects corrupt and misdirected packets before pinning', async () => {
  const { origin, id } = await offline();
  const ctx = device('other');
  const data = encodeConflict(await origin.conflicts.read(id));
  await expect(
    decodeConflict(data, { path: '/wrong', generation, id }, 'other')
  ).rejects.toThrow();
  await expect(
    decodeConflict(data, { path, generation: 'wrong', id }, 'other')
  ).rejects.toThrow();
  data[data.length - 1] = 0;
  vi.spyOn(ctx.api, 'get').mockResolvedValue({ data });
  expect((await replicateConflicts(plan([id]), ctx)).failed).toBe(1);
  expect(await ctx.conflicts.list()).toEqual([]);
  expect(await ctx.state.getFile(path)).toBeNull();
});

test('replicateConflicts preserves empty and deleted alternatives as distinct states', async () => {
  const origin = device('a');
  const file = { ...(await remoteFile('')), intent: 'delete-edit' as const };
  await expect(preserveConflict(file, bytes(''), origin)).rejects.toThrow(
    SyncConflictError
  );
  const [ref] = await origin.conflicts.list();
  const packet = encodeConflict(await origin.conflicts.read(ref!.id));
  const copy = await decodeConflict(
    packet,
    { id: ref!.id, generation, path },
    'b'
  );
  expect(copy.local).toBeUndefined();
  expect(copy.remote).toEqual(new Uint8Array());
});

test('replicateConflicts preserves ciphertext and skips only the broken record', async () => {
  const { origin, id } = await offline();
  const copy = device('copy');
  const ciphertext =
    '-----BEGIN PGP MESSAGE-----\nfixture\n-----END PGP MESSAGE-----';
  const file = {
    ...(await remoteFile(ciphertext)),
    intent: 'delete-edit' as const,
  };
  await expect(preserveConflict(file, bytes(ciphertext), copy)).rejects.toThrow(
    SyncConflictError
  );
  const [manifest] = await copy.conflicts.list();
  const packet = encodeConflict(await copy.conflicts.read(manifest!.id));
  const next = device('new');
  vi.spyOn(next.api, 'get')
    .mockRejectedValueOnce(new Error('offline'))
    .mockResolvedValue({ data: packet });
  const report = await replicateConflicts(plan([id, manifest!.id]), next);
  expect(report.failed).toBe(1);
  expect(report.received).toEqual([{ path, id: manifest!.id }]);
  expect(await next.savedSide(manifest!.id, 'remote')).toBe(ciphertext);
  expect(await origin.conflicts.list()).toHaveLength(1);
});
