import { I18N } from 'orgnote-api';
import { to } from 'orgnote-api/utils';
import { api } from 'src/boot/api';

const failure = () =>
  api.core.useNotifications().notify({ level: 'warning', message: I18N.SYNC_FAILED });

const openReview = async (id: string, binding: string) => {
  const review = await api.core.useSync().inspectConflict(id);
  const { default: ConflictComparison } = await import('src/containers/ConflictComparison.vue');
  if (review.binding !== binding) return failure();
  await api.ui.useModal().open(ConflictComparison, {
    title: I18N.REVIEW_CONFLICTS,
    closable: true,
    wide: true,
    noBodyPadding: true,
    modalProps: { review },
  });
};

const choose = async () => {
  const store = await api.core.useSync().getConflictStore();
  if (!store) return failure();
  const items = (await store.list())
    .filter((m) => m.status === 'open')
    .map((m) => ({
      title: m.path,
      description: m.replica ? I18N.SYNC_REPLICA : I18N.SYNC_LOCAL_SNAPSHOT,
      data: m.id,
      commandHandler: async () => {
        if ((await to(openReview)(m.id, store.binding)).isErr()) failure();
      },
    }));
  if (!items.length)
    return api.core.useNotifications().notify({ message: I18N.NO_SYNC_SNAPSHOTS, level: 'info' });
  await api.core.useCompletion().open<string>({
    placeholder: I18N.REVIEW_CONFLICTS,
    itemsGetter: (filter) => ({ result: items.filter((item) => item.title.includes(filter)) }),
  });
};

export const reviewConflicts = async () => {
  if ((await to(choose)()).isErr()) failure();
};
