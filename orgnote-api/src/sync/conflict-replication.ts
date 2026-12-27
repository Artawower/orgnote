import { SyncProtocolError } from './protocol-error';
import { readDecision } from './resolution/remote';
import type { AxiosInstance } from 'axios';
import { to } from '../utils/to-error';
import { runWithConcurrency } from '../utils/run-with-concurrency';
import {
  ConflictStorageError,
  type ConflictManifest,
  type ConflictStore,
} from './conflict-store';
import {
  decodeConflict,
  encodeConflict,
  type ConflictRef,
} from './conflict-wire';
import { requireSyncGeneration, syncGenerationHeaders } from './position';
import { createSyncPathIgnore } from './scan';
import type { SyncPlan, SyncState } from './types';
import { SyncReviewRequiredError } from './review-required-error';

const endpoint = '/sync/conflicts';
interface Replication {
  api: AxiosInstance;
  state: SyncState;
  conflicts: ConflictStore;
  isCurrent?: () => boolean;
  ignorePatterns?: string[];
}

interface ReplicationResult {
  available: ConflictRef[];
  received: ConflictRef[];
  failed: number;
}

const checkBinding = (ctx: Replication) => {
  if (ctx.isCurrent && !ctx.isCurrent())
    throw new SyncReviewRequiredError('profile');
};

const pull = async (ctx: Replication, ref: ConflictRef, generation: string) => {
  checkBinding(ctx);
  const response = await ctx.api.get<ArrayBuffer>(endpoint, {
    params: { id: ref.id },
    headers: syncGenerationHeaders(generation),
    responseType: 'arraybuffer',
  });
  const record = await decodeConflict(
    new Uint8Array(response.data),
    { ...ref, generation },
    ctx.conflicts.binding
  );
  checkBinding(ctx);
  await ctx.conflicts.pin(record);
};

const pushConflict = async (
  ctx: Replication,
  ref: ConflictRef,
  generation: string
) => {
  const record = await ctx.conflicts.read(ref.id);
  if (
    record.manifest.generation !== generation ||
    record.manifest.path !== ref.path
  )
    throw new ConflictStorageError();
  const bytes = encodeConflict(record);
  checkBinding(ctx);
  const result = await ctx.api.put(endpoint, bytes.buffer, {
    validateStatus: (status) => status === 204 || status === 410,
    transformRequest: [
      (body: ArrayBuffer) => {
        checkBinding(ctx);
        return body;
      },
    ],
    headers: {
      ...syncGenerationHeaders(generation),
      'Content-Type': 'application/octet-stream',
    },
  });
  if (result.status !== 204 && result.status !== 410)
    throw new SyncProtocolError('conflictAck');
};

type PullOutcome = 'available' | 'received' | 'failed';
interface Pulled {
  ref: ConflictRef;
  outcome: PullOutcome;
}

const succeeded = async (run: () => Promise<unknown>) => (await to(run)()).isOk();

// Sequential on purpose: one conflict transfer at a time keeps load and ordering predictable.
const pullRemote = (
  ctx: Replication,
  refs: ConflictRef[],
  known: Set<string>,
  generation: string
) =>
  runWithConcurrency(refs, 1, async (ref): Promise<Pulled> => {
    if (known.has(ref.id)) return { ref, outcome: 'available' };
    const pulled = await succeeded(() => pull(ctx, ref, generation));
    return { ref, outcome: pulled ? 'received' : 'failed' };
  });

const closeIfDecided = async (ctx: Replication, ref: ConflictManifest) => {
  if (await readDecision(ctx, ref)) await ctx.conflicts.close(ref.id);
};

const publishLocal = (
  ctx: Replication,
  refs: ConflictManifest[],
  generation: string
) =>
  runWithConcurrency(refs, 1, (ref) =>
    succeeded(() =>
      ref.replica
        ? closeIfDecided(ctx, ref)
        : pushConflict(ctx, ref, generation)
    )
  );

const openLocalConflicts = async (
  ctx: Replication,
  generation: string,
  ignore: (path: string) => boolean
) =>
  (await ctx.conflicts.list()).filter(
    (m) => m.status === 'open' && m.generation === generation && !ignore(m.path)
  );

const summarize = (pulled: Pulled[], pushed: boolean[]): ReplicationResult => {
  const refsWith = (outcome: PullOutcome) =>
    pulled.filter((p) => p.outcome === outcome).map((p) => p.ref);
  const received = refsWith('received');
  return {
    available: [...refsWith('available'), ...received],
    received,
    failed: refsWith('failed').length + pushed.filter((ok) => !ok).length,
  };
};

export const replicateConflicts = async (
  plan: SyncPlan,
  ctx: Replication
): Promise<ReplicationResult> => {
  const { conflicts: remote, generation } = plan;
  if (!remote || !generation) return { available: [], received: [], failed: 0 };
  checkBinding(ctx);
  requireSyncGeneration(await ctx.state.get(), generation);
  const ignore = createSyncPathIgnore(ctx.ignorePatterns);
  const local = await openLocalConflicts(ctx, generation, ignore);
  const known = new Set(local.map((m) => m.id));
  const published = new Set(remote.map((m) => m.id));
  const tracked = remote.filter((ref) => !ignore(ref.path));
  const pulled = await pullRemote(ctx, tracked, known, generation);
  checkBinding(ctx);
  const unpublished = local.filter((m) => !published.has(m.id));
  const pushed = await publishLocal(ctx, unpublished, generation);
  checkBinding(ctx);
  return summarize(pulled, pushed);
};
