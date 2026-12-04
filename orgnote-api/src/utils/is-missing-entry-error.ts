const MISSING_ENTRY_CODES = new Set(['ENOENT', 'ENOTDIR']);

/**
 * Tells whether a filesystem error means the entry no longer exists,
 * for example a dangling symlink or a file removed between listing and reading.
 */
export const isMissingEntryError = (error: unknown): boolean =>
  error instanceof Error &&
  'code' in error &&
  MISSING_ENTRY_CODES.has(String(error.code));
