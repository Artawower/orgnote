<template>
  <AppFlex column gap="md" class="review">
    <bdi>{{ current.path }}</bdi>
    <span v-if="current.replica">{{ t(I18N.SYNC_REPLICA) }}</span>
    <span v-if="current.decided">{{ t(I18N.SYNC_DECIDED) }}</span>
    <AppFlex class="alternatives" gap="md" :column="$q.screen.lt.md">
      <AppFlex v-for="(side, index) in sides" :key="side" class="side" column gap="sm">
        <strong>{{
          t(side === 'local' ? I18N.SYNC_LOCAL_SNAPSHOT : I18N.SYNC_REMOTE_SNAPSHOT)
        }}</strong>
        <div v-if="panes[index]" class="editor">
          <SourceCodeEditor
            :key="current.token"
            :model-value="panes[index].text"
            :decorations="panes[index].decorations"
            readonly
          />
        </div>
        <span v-else>{{ current[side] ? t(I18N.SYNC_BINARY) : t(I18N.SYNC_REMOVED) }}</span>
        <AppButton
          v-if="!current.decided || side === 'remote'"
          :disabled="disabled"
          @click="choose(side)"
          >{{ t(labels[side]) }}</AppButton
        >
      </AppFlex>
    </AppFlex>
    <div v-if="editing" class="editor"><SourceCodeEditor v-model="draft" :readonly="busy" /></div>
    <span role="status">{{ status ? t(status) : '' }}</span>
    <ConfirmationModal
      v-if="choice"
      :title="labels[choice]"
      :message="I18N.SYNC_PUBLISH"
      :resolver="confirm"
    />
    <AppFlex v-else gap="sm" class="actions">
      <AppButton v-if="current.both" :disabled="disabled" @click="choose('both')">{{
        t(labels.both)
      }}</AppButton>
      <AppButton v-if="current.text && !current.decided" :disabled="disabled" @click="edit">{{
        t(editing ? labels.manual : I18N.SYNC_DRAFT)
      }}</AppButton>
      <AppButton :disabled="busy" @click="refresh">{{ t(I18N.REFRESH) }}</AppButton>
      <AppButton :disabled="busy" @click="modal.close()">{{ t(I18N.CANCEL) }}</AppButton>
    </AppFlex>
  </AppFlex>
</template>
<script setup lang="ts">
import { computed, ref, shallowRef } from 'vue';
import { useI18n } from 'vue-i18n';
import { I18N, SyncReplanError, type ConflictReview, type ConflictResolution } from 'orgnote-api';
import { to } from 'orgnote-api/utils';
import { api } from 'src/boot/api';
import AppButton from 'src/components/AppButton.vue';
import AppFlex from 'src/components/AppFlex.vue';
import ConfirmationModal from 'src/components/ConfirmationModal.vue';
import { SourceCodeEditor } from './SourceCodeEditor';
import { compare, encodeDraft } from './conflict-comparison';

const props = defineProps<{ review: ConflictReview }>();
const { t } = useI18n();
const sync = api.core.useSync();
const modal = api.ui.useModal();
const current = shallowRef(props.review);
const panes = computed(() => compare(current.value));
const sides = ['local', 'remote'] as const;
const labels = {
  local: I18N.SYNC_USE_LOCAL,
  remote: I18N.SYNC_USE_REMOTE,
  manual: I18N.SYNC_APPLY_DRAFT,
  both: I18N.SYNC_BOTH,
};
const choice = ref<ConflictResolution['choice']>();
const editing = ref(false);
const draft = ref('');
const status = ref<I18N | undefined>(current.value.offline ? I18N.SYNC_OFFLINE : undefined);
const busy = computed(() => status.value === I18N.SYNC_PENDING);
const disabled = computed(
  () => busy.value || current.value.offline || status.value === I18N.SYNC_REFRESH,
);
const choose = (value: ConflictResolution['choice']) => {
  choice.value = value;
};
const edit = () => {
  if (editing.value) return choose('manual');
  draft.value = panes.value[0]?.text ?? '';
  editing.value = true;
};
const refresh = async () => {
  status.value = I18N.SYNC_PENDING;
  const result = await to(sync.inspectConflict)(current.value.id);
  if (result.isErr() || result.value.binding !== current.value.binding) {
    status.value = I18N.SYNC_FAILED;
    return;
  }
  current.value = result.value;
  status.value = current.value.offline ? I18N.SYNC_OFFLINE : undefined;
};
const confirm = async (accepted?: boolean) => {
  const selected = choice.value;
  choice.value = undefined;
  if (!accepted || !selected || disabled.value) return;
  status.value = I18N.SYNC_PENDING;
  const { id, token, local } = current.value;
  const result = await to(sync.resolveConflict)({
    id,
    token,
    choice: selected,
    draft: selected === 'manual' ? encodeDraft(draft.value, local) : undefined,
  });
  if (result.isErr()) {
    status.value = result.error instanceof SyncReplanError ? I18N.SYNC_REFRESH : I18N.SYNC_FAILED;
    return;
  }
  api.core.useNotifications().notify({ level: 'info', message: I18N.SYNC_SAVED });
  modal.close();
};
</script>
<style scoped lang="scss">
.review {
  overflow: auto;
  padding-bottom: var(--floating-padding-bottom);
  .side {
    flex: 1;
    min-width: 0;
  }
  .editor {
    height: calc(var(--modal-max-height) / 4);
    overflow: auto;
  }
  .actions {
    flex-wrap: wrap;
  }
  :deep(.difference) {
    background: var(--bg-hover);
    text-decoration: underline var(--accent);
  }
}
</style>
