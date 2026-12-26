import type { LocalFile, SyncedFile } from './types';

// Coarse filesystem clocks can hide a second write within the same tick.
const RECENT_WRITE_MS = 5_000;
export const FULL_VERIFICATION_INTERVAL_MS = 60 * 60 * 1000;

// A confirmed hash stands in for a read only while size and mtime are unchanged.
export const verifiedHash = (
  file: LocalFile,
  stored: SyncedFile | undefined,
  now: number
): string | undefined => {
  if (stored?.status !== 'synced' || stored.deleted || stored.attemptedHash)
    return;
  if (!stored.contentHash || !(stored.mtime > 0)) return;
  if (stored.mtime !== file.mtime || stored.size !== file.size) return;
  if (now - file.mtime < RECENT_WRITE_MS) return;
  return stored.contentHash;
};

// A missing, non-finite or future time (clock rollback) forces a full pass.
export const needsFullVerification = (
  lastVerifiedAt: number | undefined,
  now = Date.now()
): boolean =>
  !lastVerifiedAt ||
  !Number.isFinite(lastVerifiedAt) ||
  lastVerifiedAt > now ||
  now - lastVerifiedAt >= FULL_VERIFICATION_INTERVAL_MS;
