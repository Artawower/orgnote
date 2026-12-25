import { SyncReviewRequiredError } from './review-required-error';
import type { SyncPosition, SyncStateData } from './types';

export const syncGenerationHeaders = (generation?: string) =>
  generation ? { 'X-Sync-Generation': generation } : undefined;

export const getSyncCheckpoint = (state: SyncStateData): string | undefined =>
  state.replay?.checkpoint ?? state.checkpoint;

export const requireSyncGeneration = <T extends SyncPosition>(
  state: T | null | undefined,
  generation: string | undefined
): T => {
  if (!state || state.generation !== generation)
    throw new SyncReviewRequiredError('generation');
  return state;
};
