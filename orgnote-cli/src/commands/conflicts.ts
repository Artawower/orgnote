import { readFile } from 'node:fs/promises';
import {
  inspectConflict,
  resolveConflict,
  recoverConflicts,
  createSyncPathIgnore,
  SyncReplanError,
} from 'orgnote-api';
import type { CliArguments } from '../cli.js';
import type { OrgNotePublishedConfig } from '../config.js';
import { withSyncLock } from '../sync-lock.js';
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

const resolve = async (
  ctx: Awaited<ReturnType<typeof reviewContext>>,
  args: CliArguments
) => {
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

export const runConflictCommand = (
  config: OrgNotePublishedConfig,
  args: CliArguments
) =>
  withSyncLock(config.rootFolder, async () => {
    const ctx = await reviewContext(config);
    const ignore = createSyncPathIgnore(ctx.ignorePatterns);
    if (args.action === 'list')
      return (await ctx.conflicts.list())
        .filter((m) => m.status === 'open' && !ignore(m.path))
        .map(({ id, path, replica }) => ({
          id,
          path,
          replica: Boolean(replica),
          status: 'needs-review',
        }));
    if (args.action === 'resolve') return resolve(ctx, args);
    if (args.action !== 'inspect' || !args.id) throw new SyncReplanError();
    const {
      local,
      remote,
      both,
      id,
      path,
      token,
      text,
      decided,
      replica,
      offline,
    } = await inspectConflict(ctx, args.id);
    return {
      id,
      path,
      token,
      text,
      decided,
      replica,
      offline,
      status: offline ? 'offline' : 'needs-review',
      local: base64(local),
      remote: base64(remote),
      both: base64(both),
    };
  });
