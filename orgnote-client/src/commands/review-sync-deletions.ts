import { I18N, reviewHeldDeletions, type PlannedDeletion } from 'orgnote-api';
import { to } from 'orgnote-api/utils';
import { api } from 'src/boot/api';
import ConfirmationModal from 'src/components/ConfirmationModal.vue';
import { defineComponent, h } from 'vue';
import { useI18n } from 'vue-i18n';

const displayPath = (path: string) =>
  JSON.stringify(path).replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, (char) =>
    `\\u{${char.codePointAt(0)?.toString(16)}}`,
  );

const confirmDeletions = async (held: readonly PlannedDeletion[]) => {
  const modal = api.ui.useModal();
  const approval = Symbol();
  const resolver = (confirmed?: boolean) => modal.close(confirmed === true ? approval : undefined);
  // Keep paths out of the confirmation modal's translation keys and missing-key logs.
  const preview = defineComponent(() => {
    const { t } = useI18n({ useScope: 'global' });
    return () => h('div', [
      ...held.map(({ path, localHash }) => h('p', [
        t(localHash ? I18N.DELETE_SYNC_LOCAL : I18N.DELETE_SYNC_REMOTE),
        h('bdi', { style: { whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' } }, displayPath(path)),
      ])),
      h(ConfirmationModal, { message: I18N.SYNC_FILES_DESCRIPTION, resolver }),
    ]);
  });
  const result = await modal.open(preview, { title: I18N.REVIEW_SYNC_DELETIONS, closable: true });
  return result === approval;
};

export const reviewSyncDeletions = async (): Promise<void> => {
  const sync = api.core.useSync();
  const notifications = api.core.useNotifications();
  const result = await to(async () => {
    const plan = await sync.createPlan();
    if (!plan) return;
    if (!plan.heldDeletions?.length) {
      notifications.notify({ message: I18N.NO_HELD_DELETIONS, level: 'info' });
      return;
    }
    if (await reviewHeldDeletions(plan, confirmDeletions)) await sync.executePlan(plan);
  })();
  if (result.isErr()) {
    notifications.notify({ message: I18N.ERROR, description: I18N.REVIEW_SYNC_DELETIONS, level: 'warning' });
  }
};
