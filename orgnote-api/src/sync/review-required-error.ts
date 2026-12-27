const messages = {
  staleProfile: 'Sync profile is no longer current',
  stalePlan: 'Sync plan is no longer current',
  generation: 'Sync generation changed. Review required.',
  checkpoint: 'Sync checkpoint changed. Review required.',
  position: 'Sync checkpoint or generation changed. Review required.',
  replay: 'Invalid sync replay. Review required.',
  rejected: 'Sync rejected. Review required.',
  reset:
    'Remote reset detected. Review local files and reconnect with an empty vault.',
  profile: 'Sync profile changed. Review and reset the local sync cache.',
};

export class SyncReviewRequiredError extends Error {
  constructor(readonly reason: keyof typeof messages) {
    super(messages[reason]);
    this.name = 'SyncReviewRequiredError';
  }
}
