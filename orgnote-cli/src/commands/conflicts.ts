import { readFile } from 'node:fs/promises';
import {
  inspectConflict,
  resolveConflict,
  settleIdenticalConflicts,
  recoverConflicts,
  createSyncPathIgnore,
  SyncReplanError,
  type ConflictReview,
} from 'orgnote-api';
import type { CliArguments } from '../cli.js';
import type { OrgNotePublishedConfig } from '../config.js';
import { getLogger } from '../logger.js';
import { withSyncLock } from '../sync-lock.js';
import { assertProfileNotForgotten } from './forget.js';
import { createExecutor, initDependencies } from './sync.js';

const base64 = (bytes?: Uint8Array) =>
  bytes && Buffer.from(bytes).toString('base64');

const reviewContext = async (config: OrgNotePublishedConfig) => {
  const deps = initDependencies(config);
  const { state, conflicts, api } = deps;
  await recoverConflicts(state, conflicts);
  const { generation } = await state.get();
  return {
    ...deps,
    api: api.http,
    executor: createExecutor(api, generation),
    serverTime: new Date().toISOString(),
    recoverableWrites: true,
  };
};

type ReviewContext = Awaited<ReturnType<typeof reviewContext>>;

// Call while holding the vault lock.
export const settleConflictsAlreadyEqual = async (config: OrgNotePublishedConfig) => {
  const logger = getLogger();
  const { settled, failed } = await settleIdenticalConflicts(await reviewContext(config));
  if (settled) logger.info('Closed %d conflicts the server already resolved to the local version', settled);
  if (failed) logger.debug('%d conflicts could not be checked and stay open for review', failed);
};

const resolve = async (ctx: ReviewContext, args: CliArguments) => {
  const { id, token, choice } = args;
  if (!id || !token || !choice) throw new SyncReplanError();
  if (
    choice !== 'local' &&
    choice !== 'remote' &&
    choice !== 'both' &&
    choice !== 'manual'
  )
    throw new SyncReplanError();
  const draft =
    choice === 'manual' && args.draft ? await readFile(args.draft) : undefined;
  await resolveConflict(ctx, { id, token, choice, draft });
  return { status: 'synced' };
};

const list = async (ctx: ReviewContext) => {
  const ignore = createSyncPathIgnore(ctx.ignorePatterns);
  return (await ctx.conflicts.list())
    .filter((m) => m.status === 'open' && !ignore(m.path))
    .map(({ id, path, replica }) => ({
      id,
      path,
      replica: Boolean(replica),
      status: 'needs-review',
    }));
};

// Only the fields orgnote.el reads; the sides travel as base64.
const toInspection = (review: ConflictReview) => {
  const { id, path, token, text, decided, replica, offline } = review;
  return {
    id,
    path,
    token,
    text,
    decided,
    replica,
    offline,
    status: offline ? 'offline' : 'needs-review',
    local: base64(review.local),
    remote: base64(review.remote),
    both: base64(review.both),
  };
};

const inspect = async (ctx: ReviewContext, { id }: CliArguments) => {
  if (!id) throw new SyncReplanError();
  return toInspection(await inspectConflict(ctx, id));
};

const actions = { list, inspect, resolve };

const findAction = (action?: string) =>
  action && Object.hasOwn(actions, action)
    ? actions[action as keyof typeof actions]
    : undefined;

export const runConflictCommand = (
  config: OrgNotePublishedConfig,
  args: CliArguments
) =>
  withSyncLock(config.rootFolder, async () => {
    assertProfileNotForgotten(config);
    const action = findAction(args.action);
    if (!action) throw new SyncReplanError();
    return action(await reviewContext(config), args);
  });
