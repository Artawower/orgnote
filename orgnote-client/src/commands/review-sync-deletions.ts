import { I18N, reviewHeldDeletions, type PlannedDeletion } from 'orgnote-api';
import { to } from 'orgnote-api/utils';
import { api } from 'src/boot/api';
import SyncDeletionReview from 'src/containers/SyncDeletionReview.vue';

const confirmDeletions = async (held: readonly PlannedDeletion[]) => {
  const modal = api.ui.useModal();
  const approval = Symbol();
  const resolver = (confirmed?: boolean) => modal.close(confirmed === true ? approval : undefined);
  const result = await modal.open(SyncDeletionReview, {
    title: I18N.REVIEW_SYNC_DELETIONS,
    closable: true,
    modalProps: { held, resolver },
  });
  return result === approval;
};

const reviewCurrentPlan = async (): Promise<void> => {
  const sync = api.core.useSync();
  const plan = await sync.createPlan();
  if (!plan) return;
  if (!plan.heldDeletions?.length) {
    api.core.useNotifications().notify({ message: I18N.NO_HELD_DELETIONS, level: 'info' });
    return;
  }
  if (await reviewHeldDeletions(plan, confirmDeletions)) await sync.executePlan(plan);
};

export const reviewSyncDeletions = async (): Promise<void> => {
  const result = await to(reviewCurrentPlan)();
  if (result.isOk()) return;
  api.core.useNotifications().notify({
    message: I18N.ERROR,
    description: I18N.REVIEW_SYNC_DELETIONS,
    level: 'warning',
  });
};
