const messages = {
  binaryRead: 'Invalid binary sync read',
  invalidPath: 'Invalid sync path',
  ambiguousPaths: 'Ambiguous or invalid sync paths',
  brokenLink: 'Cannot sync broken symlink',
  missingEntry: 'Missing directory entry',
};

export class SyncScanError extends Error {
  constructor(readonly reason: keyof typeof messages) {
    super(messages[reason]);
    this.name = 'SyncScanError';
  }
}
