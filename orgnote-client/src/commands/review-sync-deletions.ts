import { I18N, reviewHeldDeletions, type PlannedDeletion } from 'orgnote-api';
import { to } from 'orgnote-api/utils';
import { api } from 'src/boot/api';
import ConfirmationModal from 'src/components/ConfirmationModal.vue';
import { defineComponent, h } from 'vue';
import { useI18n } from 'vue-i18n';

const invisiblePathCharacters = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu;

const displayPath = (path: string) =>
  JSON.stringify(path).replace(
    invisiblePathCharacters,
    (char) => `\\u{${char.codePointAt(0)?.toString(16)}}`,
  );

const deletionPreview = (held: readonly PlannedDeletion[], resolver: (confirmed?: boolean) => void) =>
  // Keep paths out of the confirmation modal's translation keys and missing-key logs.
  defineComponent(() => {
    const { t } = useI18n({ useScope: 'global' });
    return () =>
      h('div', [
        ...held.map(({ path, localHash }) =>
          h('p', [
            t(localHash ? I18N.DELETE_SYNC_LOCAL : I18N.DELETE_SYNC_REMOTE),
            h(
              'bdi',
              { style: { whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' } },
              displayPath(path),
            ),
          ]),
        ),
        h(ConfirmationModal, { message: I18N.SYNC_FILES_DESCRIPTION, resolver }),
      ]);
  });

const confirmDeletions = async (held: readonly PlannedDeletion[]) => {
  const modal = api.ui.useModal();
  const approval = Symbol();
  const resolver = (confirmed?: boolean) => modal.close(confirmed === true ? approval : undefined);
  const preview = deletionPreview(held, resolver);
  const result = await modal.open(preview, { title: I18N.REVIEW_SYNC_DELETIONS, closable: true });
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
