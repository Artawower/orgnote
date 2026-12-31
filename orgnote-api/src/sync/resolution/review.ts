import { isAxiosError } from 'axios';
import { to } from '../../utils/to-error';
import { makeRecord } from '../operations/pin-conflict';
import {
  conflictState,
  verifyConflict,
  type ConflictRecord,
} from '../conflict-store';
import { SyncReplanError } from '../guard';
import { canMerge, canReviewText } from '../merge/file-merge';
import { assertCurrent, readLocal } from '../operations/local';
import { verifiedMergeBase } from '../operations/merge-base';
import { requireSyncGeneration } from '../position';
import { createSyncPathIgnore, quarantinePaths } from '../scan';
import { hashContent } from '../utils/content-hash';
import { readDecision, readHead, type ReviewContext } from './remote';

export interface ConflictReview {
  id: string;
  binding: string;
  path: string;
  generation?: string;
  replica: boolean;
  token: string;
  local?: Uint8Array;
  remote?: Uint8Array;
  both?: Uint8Array;
  base?: Uint8Array;
  text: boolean;
  workingHash?: string;
  remoteHash: string;
  version: number;
  offline: boolean;
  decided: boolean;
}

const mergeBase = async (ctx: ReviewContext, review: ConflictReview) => {
  if (!review.text || review.replica) return;
  const base = await verifiedMergeBase(review.path, ctx);
  return base && canReviewText(base) ? base : undefined;
};

const appendBoth = (review: ConflictReview) => {
  const { path, local, remote, base } = review;
  if (!local || !remote || !path.endsWith('.org')) return;
  const newline = 10;
  if (!base?.length || base.at(-1) !== newline || local.at(-1) !== newline)
    return;
  if (local.length <= base.length || remote.length <= base.length) return;
  if (!base.every((b, i) => local[i] === b && remote[i] === b)) return;
  const a = local.subarray(base.length),
    b = remote.subarray(base.length);
  if (a.subarray(0, b.length).every((byte, i) => byte === b[i])) return;
  if (b.subarray(0, a.length).every((byte, i) => byte === a[i])) return;
  const combined = new Uint8Array(local.length + b.length);
  combined.set(local);
  combined.set(b, local.length);
  if (canMerge(path, combined)) return combined;
};

const currentRecord = async (ctx: ReviewContext, id: string) => {
  const store = ctx.conflicts;
  const record = await verifyConflict(await store.read(id), store.binding, id);
  const { manifest: m } = record;
  const state = requireSyncGeneration(await ctx.state.get(), m.generation);
  const blocked = new Set<string>();
  quarantinePaths([m.path, ...Object.keys(state.files)], [], blocked);
  if (
    m.status !== 'open' ||
    blocked.has(m.path) ||
    !m.path.startsWith('/') ||
    m.path.startsWith('//') ||
    createSyncPathIgnore(ctx.ignorePatterns)(m.path)
  )
    throw new SyncReplanError();
  const stored = state.files[m.path];
  if (
    m.replica
      ? stored?.status === 'conflict'
      : stored?.conflictId !== id || stored.status !== 'conflict'
  )
    throw new SyncReplanError();
  return record;
};

const observe = async (ctx: ReviewContext, record: ConflictRecord) => {
  const { manifest: m } = record;
  const decided = await readDecision(ctx, m);
  const { remote, version } = await readHead(ctx, m.path);
  if (version < (m.remoteVersion ?? 0)) throw new SyncReplanError();
  return { remote, version, decided };
};

const digest = (bytes?: Uint8Array) => (bytes ? hashContent(bytes) : undefined);
const reviewToken = async (r: ConflictReview) => {
  const fields = [
    r.binding,
    r.id,
    r.version,
    r.workingHash,
    r.remoteHash,
    r.decided,
    r.replica,
    await digest(r.both),
  ];
  return hashContent(new TextEncoder().encode(JSON.stringify(fields)));
};

const refreshLaterEdit = async (
  ctx: ReviewContext,
  record: ConflictRecord,
  review: ConflictReview
) => {
  const {
    local,
    remote,
    version,
    path,
    workingHash,
    remoteHash,
    decided,
    replica,
    id,
  } = review;
  if (
    !decided ||
    replica ||
    (workingHash ?? '') === remoteHash ||
    workingHash === (await digest(record.local))
  )
    return;
  const intent = !local ? 'delete-edit' : !remote ? 'edit-delete' : undefined;
  const next = await makeRecord(
    { path, version, deleted: !remote, updatedAt: '', intent },
    { local, remote },
    {
      binding: review.binding,
      generation: review.generation,
      base: record.manifest.base,
    }
  );
  const stored = await ctx.state.getFile(path);
  if (stored?.conflictId !== id) throw new SyncReplanError();
  assertCurrent(ctx);
  await ctx.conflicts.pin(next);
  assertCurrent(ctx);
  await ctx.state.setFile(path, conflictState(next.manifest, stored));
  ctx.persist?.();
  await ctx.conflicts.close(id);
  review.id = next.manifest.id;
  review.decided = false;
};

const comparison = async (
  ctx: ReviewContext,
  record: ConflictRecord
): Promise<ConflictReview> => {
  const { manifest: m } = record;
  const observed = await to(observe)(ctx, record);
  if (
    observed.isErr() &&
    (!isAxiosError(observed.error) || observed.error.response)
  )
    throw observed.error;
  const offline = observed.isErr();
  const { remote, version, decided } = observed.isOk()
    ? observed.value
    : { remote: record.remote, version: m.remoteVersion ?? 0, decided: false };
  const working = await readLocal(m.path, ctx);
  const local = m.replica || offline ? record.local : working;
  const text = Boolean(
    local && remote && canReviewText(local) && canReviewText(remote)
  );
  return {
    id: m.id,
    binding: m.binding,
    path: m.path,
    generation: m.generation,
    replica: Boolean(m.replica),
    local,
    remote,
    version,
    offline,
    decided,
    text,
    token: '',
    workingHash: await digest(working),
    remoteHash: (await digest(remote)) ?? '',
  };
};

export const inspectConflict = async (
  ctx: ReviewContext,
  id: string,
  refresh = true
): Promise<ConflictReview> => {
  const record = await currentRecord(ctx, id);
  const review = await comparison(ctx, record);
  if (refresh) await refreshLaterEdit(ctx, record, review);
  if (!review.offline && !review.decided) {
    review.base = await mergeBase(ctx, review);
    review.both = appendBoth(review);
  }
  if (!review.offline) review.token = await reviewToken(review);
  assertCurrent(ctx);
  return review;
};
