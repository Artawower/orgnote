import { isAxiosError } from 'axios';
import { to } from '../../utils/to-error';
import type { ReviewContext } from './remote';
import { resolveConflict } from './resolve';
import { inspectConflict, type ConflictReview } from './review';

// Legacy conflicts have no generation: resolving them would advance the legacy since-cursor.
const alreadyEqual = (review: ConflictReview) =>
  review.generation !== undefined &&
  !review.decided &&
  !review.replica &&
  review.remoteHash !== '' &&
  review.workingHash === review.remoteHash;

type Outcome = 'settled' | 'kept' | 'offline';

const settle = async (ctx: ReviewContext, id: string): Promise<Outcome> => {
  const review = await inspectConflict(ctx, id, false);
  if (review.offline) return 'offline';
  if (!alreadyEqual(review)) return 'kept';
  await resolveConflict(ctx, { id, token: review.token, choice: 'remote' });
  return 'settled';
};

const unreachable = (error: unknown) => isAxiosError(error) && !error.response;

// Goes through the regular review and resolution, so every check and the server decision still apply.
// Stops once the server is unreachable, so an outage costs one request timeout, not one per conflict.
export const settleIdenticalConflicts = async (ctx: ReviewContext) => {
  const open = (await ctx.conflicts.list()).filter(
    (m) => m.status === 'open' && !m.replica && m.generation !== undefined
  );
  const tally = { settled: 0, failed: 0 };
  for (const { id } of open) {
    const result = await to(settle)(ctx, id);
    if (result.isErr()) tally.failed += 1;
    if (result.isOk() && result.value === 'settled') tally.settled += 1;
    const offline = result.isOk()
      ? result.value === 'offline'
      : unreachable(result.error);
    if (offline) break;
  }
  return tally;
};
