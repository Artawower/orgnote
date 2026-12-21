import { expect, test } from 'vitest';
import { createMemorySyncState } from '../memory-state';
import { createPlan } from '../plan';
import { recoverState, reviewHeldDeletions } from '../recovery';

const path = '/note.org';
const serverTime = '2024-01-01T00:00:00Z';
const attempt = {
  mtime: 1,
  size: 1,
  version: 1,
  contentHash: 'a',
  attemptedHash: 'b',
};

test.each(['synced', 'uploading'] as const)(
  'recoverState preserves a separate attempted hash (%s)',
  async (status) => {
    const state = createMemorySyncState({
      files: { [path]: { ...attempt, status } },
    });
    await recoverState(state);
    expect(await state.getFile(path)).toMatchObject(attempt);
    const remote = {
      path,
      version: 2,
      contentHash: 'B',
      deleted: false,
      updatedAt: serverTime,
    };
    const input = {
      stateData: await state.get(),
      remoteFiles: [remote],
      deletedLocally: [],
      serverTime,
    };
    const file = { path, mtime: 2, size: 1, contentHash: 'b' };
    const identical = createPlan({ ...input, localFiles: [file] });
    expect(identical.toUpload).toEqual([]);
    expect(identical.toDownload).toEqual([{ ...remote, localHash: 'b' }]);
    const edited = createPlan({
      ...input,
      localFiles: [{ ...file, contentHash: 'c' }],
    });
    expect(edited.toUpload).toEqual([]);
    expect(edited.toDownload).toEqual([
      { ...remote, localHash: 'c', intent: 'recover' },
    ]);
  }
);

test.each(['uploading', 'downloading'] as const)(
  'recoverState discards unsafe legacy %s metadata',
  async (status) => {
    const file = {
      mtime: 1,
      size: 1,
      contentHash: 'b',
      version: 1,
      status,
      syncedAt: serverTime,
    };
    const state = createMemorySyncState({ files: { [path]: file } });
    await recoverState(state);
    expect(await state.getFile(path)).toEqual({
      mtime: 0,
      size: 0,
      status: 'pending',
    });
  }
);


test('reviewHeldDeletions authorizes only the exact previewed deletes, once, without clearing quarantine', async () => {
  const remote = { path, version: 7 };
  const local = { path: '/local.org', version: 3, localHash: 'original' };
  const plan = createPlan({ localFiles: [], deletedLocally: [], remoteFiles: [], stateData: { files: {} }, serverTime });
  plan.heldDeletions = [local, remote];
  plan.blocked = [path, local.path, '/blocked.org'];
  expect(await reviewHeldDeletions(plan, async () => false)).toBe(false);
  expect(plan.toDeleteLocal).toEqual([]);
  expect(plan.toDeleteRemote).toEqual([]);
  expect(await reviewHeldDeletions(plan, async preview => {
    expect(preview).toEqual([local, remote]);
    return true;
  })).toBe(true);
  expect(await reviewHeldDeletions(plan, async () => true)).toBe(false);
  expect(plan.toDeleteLocal).toEqual([{ ...local, reviewed: true }]);
  expect(plan.toDeleteRemote).toEqual([{ ...remote, reviewed: true }]);
  expect(plan.blocked).toEqual(['/blocked.org']);
});
