const messages = {
  missingSnapshot: 'Missing journaled sync state',
  invalidSnapshot: 'Invalid journaled sync state',
  invalidMarker: 'Invalid sync state journal',
  invalidUpdate: 'Invalid sync state update',
  corruptRecord: 'Corrupt sync state journal',
};

export class SyncJournalError extends Error {
  constructor(readonly reason: keyof typeof messages) {
    super(messages[reason]);
    this.name = 'SyncJournalError';
  }
}
