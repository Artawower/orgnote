import { SyncProtocolError } from './protocol-error';
import { readDecision } from './resolution/remote';
import type { AxiosInstance } from 'axios';
import { to } from '../utils/to-error';
import { ConflictStorageError, type ConflictStore } from './conflict-store';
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

export const replicateConflicts = async (
  plan: SyncPlan,
  ctx: Replication
): Promise<ReplicationResult> => {
  const { conflicts: remote, generation } = plan;
  const result: ReplicationResult = { available: [], received: [], failed: 0 };
  if (!remote || !generation) return result;
  checkBinding(ctx);
  requireSyncGeneration(await ctx.state.get(), generation);
  const ignore = createSyncPathIgnore(ctx.ignorePatterns);
  const local = (await ctx.conflicts.list()).filter(
    (m) => m.status === 'open' && m.generation === generation && !ignore(m.path)
  );
  const known = new Set(local.map((m) => m.id));
  const published = new Set(remote.map((m) => m.id));
  for (const ref of remote) {
    if (ignore(ref.path)) continue;
    if (known.has(ref.id)) result.available.push(ref);
    else if ((await to(pull)(ctx, ref, generation)).isErr()) result.failed++;
    else result.received.push(ref);
  }
  checkBinding(ctx);
  for (const ref of local) {
    if (published.has(ref.id)) continue;
    if (ref.replica) {
      const resultOfClose = await to(async () => {
        if (await readDecision(ctx, ref)) await ctx.conflicts.close(ref.id);
      })();
      if (resultOfClose.isErr()) result.failed++;
      continue;
    }
    if ((await to(pushConflict)(ctx, ref, generation)).isErr()) result.failed++;
  }
  checkBinding(ctx);
  result.available.push(...result.received);
  return result;
};
