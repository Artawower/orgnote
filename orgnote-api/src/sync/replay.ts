import { SyncReviewRequiredError } from './review-required-error';
import type { RemoteFile, SyncPlan, SyncState, SyncStateData } from './types';
import { validChange } from './changes-response';

export const replayFiles = (
  state: SyncStateData,
  incoming: RemoteFile[]
): RemoteFile[] => {
  const replay = state.replay;
  if (!replay) return incoming;
  if (
    !state.generation ||
    !replay.checkpoint ||
    !Array.isArray(replay.files) ||
    !replay.files.every(validChange)
  )
    throw new SyncReviewRequiredError('replay');
  const updated = new Set(incoming.map(({ path }) => path));
  return [
    ...replay.files.filter(({ path }) => !updated.has(path)),
    ...incoming,
  ];
};

export const captureSyncReplay = async (
  plan: SyncPlan,
  state: SyncState
): Promise<void> => {
  const { generation, checkpoint, received } = plan;
  if (!generation || !checkpoint || !received || !state.saveReplay) return;
  const blocked = new Set(plan.blocked);
  const downloads = new Set(plan.toDownload.map(({ path }) => path));
  const { files } = await state.get();
  const pending = received.filter((remote) => {
    const stored = files[remote.path];
    if (blocked.has(remote.path)) return true;
    if (!stored) return !remote.deleted || downloads.has(remote.path);
    if (stored.status !== 'synced' || stored.attemptedHash)
      return true;
    if (stored.version !== remote.version)
      return (stored.version ?? 0) < remote.version;
    return (
      Boolean(stored.deleted) !== remote.deleted ||
      (!remote.deleted && stored.contentHash !== remote.contentHash)
    );
  });
  await state.saveReplay({ checkpoint, files: pending }, generation);
};
