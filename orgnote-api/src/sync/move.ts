import { SyncReplanError } from './guard';
import { checkLocal } from './operations/local';
import { confirmedLive } from './plan';
import type {
  PlannedDeletion,
  SyncedFile,
  SyncContext,
  SyncPlan,
  SyncStateData,
} from './types';

type Candidate = { path: string; contentHash?: string };

const uniquePathsByHash = (files: Candidate[]) => {
  const paths = new Map<string, string | undefined>();
  files.forEach(({ path, contentHash }) => {
    if (!contentHash) return;
    const hash = contentHash.toLowerCase();
    paths.set(hash, paths.has(hash) ? undefined : path);
  });
  return paths;
};

const matchMoves = (
  sources: PlannedDeletion[],
  destinations: Candidate[],
  state: SyncStateData
): string[] => {
  if (!sources.length || !destinations.length) return [];
  const targets = uniquePathsByHash(destinations);
  const hashOf = ({ path }: PlannedDeletion) => state.files[path]?.contentHash;
  const origins = uniquePathsByHash(
    sources.map((file) => ({ path: file.path, contentHash: hashOf(file) }))
  );
  return sources.flatMap((source) => {
    const hash = hashOf(source)?.toLowerCase();
    const target = hash && targets.get(hash);
    if (!target || !origins.get(hash)) return [source.path];
    source.movedTo = target;
    return [];
  });
};

export const holdUncertainMoves = (plan: SyncPlan, state: SyncStateData) => {
  const added = ({ path }: Candidate) =>
    !state.files[path]?.version || state.files[path].deleted;
  const uploads = plan.toUpload.filter(added);
  const downloads = plan.toDownload.filter(
    (file) => !file.deleted && added(file)
  );
  return new Set([
    ...matchMoves(plan.toDeleteRemote, uploads, state),
    ...matchMoves(
      plan.toDeleteLocal.filter((file) => file.localHash),
      downloads,
      state
    ),
  ]);
};

export const checkMoveDestination = async (
  { movedTo, reviewed }: PlannedDeletion,
  source: SyncedFile | null,
  ctx: SyncContext
) => {
  if (!reviewed && source?.pendingMoveTo && source.pendingMoveTo !== movedTo)
    throw new SyncReplanError();
  if (!movedTo) return;
  const expected = source?.contentHash;
  const target = await ctx.state.getFile(movedTo);
  if (
    !expected ||
    !target ||
    !confirmedLive(target) ||
    target.contentHash !== expected
  )
    throw new SyncReplanError();
  await checkLocal(movedTo, expected, ctx);
};
