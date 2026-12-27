import { SyncReplanError } from './guard';
import type {
  PlannedDeletion,
  SyncPlan,
  SyncState,
  SyncStateData,
} from './types';

export const withDeletionHolds = (
  files: SyncStateData['files'],
  paths: readonly string[]
) => {
  const updated = { ...files };
  paths.forEach((path) => {
    const file = files[path];
    if (file?.status === 'synced' && !file.deleted)
      updated[path] = { ...file, deletionHeld: true };
  });
  return updated;
};

export const protectDeletionSources = async (plan: SyncPlan, state: SyncState) => {
  const moves = [...plan.toDeleteLocal, ...plan.toDeleteRemote].filter(
    (file) => file.movedTo
  );
  const held = plan.heldDeletions?.map(({ path }) => path);
  if (held?.length) await state.holdDeletions(held);
  for (const { path, movedTo, reviewed } of moves) {
    const file = await state.getFile(path);
    if (!file || (file.deletionHeld && !reviewed)) throw new SyncReplanError();
    await state.setFile(path, { ...file, pendingMoveTo: movedTo });
  }
};

export const reviewHeldDeletions = async (
  plan: SyncPlan,
  confirm: (held: readonly PlannedDeletion[]) => Promise<boolean>
): Promise<boolean> => {
  const held = plan.heldDeletions;
  if (!held?.length || held.some((file) => file.reviewed)) return false;
  const preview = held.map((file) => Object.freeze({ ...file }));
  if (!(await confirm(Object.freeze(preview))) || held !== plan.heldDeletions)
    return false;
  const reviewed = new Set(preview.map((file) => file.path));
  plan.blocked = plan.blocked?.filter((path) => !reviewed.has(path));
  plan.heldDeletions = preview.map((file) => ({ ...file, reviewed: true }));
  plan.heldDeletions.forEach((file) => {
    const deletions = file.localHash ? plan.toDeleteLocal : plan.toDeleteRemote;
    deletions.push(file);
  });
  return true;
};

export const recoverState = async (state: SyncState): Promise<void> => {
  const { files } = await state.get();
  for (const [path, file] of Object.entries(files)) {
    if (file.status !== 'uploading' && file.status !== 'downloading') continue;
    // Legacy attempts overwrote the base hash. Do not trust them as deletion evidence.
    const confirmed = file.attemptedHash ? file : { mtime: 0, size: 0 };
    await state.setFile(path, { ...confirmed, status: 'pending' });
  }
};
