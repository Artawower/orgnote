const messages = {
  repeatedCursor: 'Change feed cursor repeated',
  unversionedDelete: 'Remote deletion requires a confirmed version',
  uploadAck: 'Invalid sync acknowledgement',
  deletionAck: 'Invalid deletion acknowledgement',
  conflictAck: 'Invalid conflict acknowledgement',
};

export class SyncProtocolError extends Error {
  constructor(readonly reason: keyof typeof messages) {
    super(messages[reason]);
    this.name = 'SyncProtocolError';
  }
}
