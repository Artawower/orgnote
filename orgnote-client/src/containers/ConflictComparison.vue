<template>
  <safe-area fit>
    <container-layout class="conflict-review" gap="md">
      <card-wrapper padding>
        <app-flex column start align-stretch gap="xs">
          <bdi class="path">{{ current.path }}</bdi>
          <span v-for="note in notes" :key="note" class="note">{{ t(note) }}</span>
        </app-flex>
      </card-wrapper>
      <template v-if="current.text">
        <app-flex class="legend" row start align-center gap="md">
          <span class="removed">− {{ t(I18N.SYNC_REMOTE_SNAPSHOT) }}</span>
          <span class="added">+ {{ t(I18N.SYNC_LOCAL_SNAPSHOT) }}</span>
          <span v-if="editable">{{ t(I18N.SYNC_DIFFERENCES_LEFT) }}: {{ remaining }}</span>
        </app-flex>
        <div class="editor">
          <source-code-editor
            :key="current.token"
            v-model="result"
            :extensions="merge"
            :readonly="!editable || busy"
          />
        </div>
      </template>
      <template v-else>
        <card-wrapper v-for="side in sides" :key="side.name" padding>
          <app-flex column start align-stretch gap="sm">
            <strong>{{ t(SIDE_LABELS[side.name]) }}</strong>
            <div v-if="side.text !== undefined" class="editor">
              <source-code-editor :model-value="side.text" readonly />
            </div>
            <span v-else class="note">{{ side.summary }}</span>
          </app-flex>
        </card-wrapper>
      </template>

      <template #footer>
        <app-flex column start align-stretch gap="sm">
          <span role="status" class="note">{{ status ? t(status) : '' }}</span>
          <confirmation-modal
            v-if="choice"
            :title="CHOICE_LABELS[choice]"
            :message="I18N.SYNC_PUBLISH"
            :resolver="confirm"
          />
          <template v-else>
            <menu-group>
              <menu-item v-if="editable && separable" :disabled="busy" @click="applySeparable">
                {{ t(I18N.SYNC_APPLY_NON_OVERLAPPING) }}
              </menu-item>
              <menu-item
                v-for="option in choices"
                :key="option"
                :type="option === 'manual' ? 'info' : 'plain'"
                :disabled="disabled"
                @click="choice = option"
              >
                {{ t(CHOICE_LABELS[option]) }}
              </menu-item>
            </menu-group>
            <menu-group>
              <menu-item :disabled="busy" @click="refresh">{{ t(I18N.REFRESH) }}</menu-item>
              <menu-item :disabled="busy" @click="modal.close()">{{ t(I18N.CANCEL) }}</menu-item>
            </menu-group>
          </template>
        </app-flex>
      </template>
    </container-layout>
  </safe-area>
</template>

<script setup lang="ts">
import { computed, ref, shallowRef } from 'vue';
import { useI18n } from 'vue-i18n';
import type { EditorView } from '@codemirror/view';
import { I18N, SyncReplanError, type ConflictReview, type ConflictResolution } from 'orgnote-api';
import { isPresent, to } from 'orgnote-api/utils';
import { api } from 'src/boot/api';
import AppFlex from 'src/components/AppFlex.vue';
import CardWrapper from 'src/components/CardWrapper.vue';
import ConfirmationModal from 'src/components/ConfirmationModal.vue';
import ContainerLayout from 'src/components/ContainerLayout.vue';
import MenuGroup from 'src/components/MenuGroup.vue';
import SafeArea from 'src/components/SafeArea.vue';
import MenuItem from 'src/containers/MenuItem.vue';
import { SourceCodeEditor } from './SourceCodeEditor';
import {
  applyNonOverlapping,
  countChunks,
  decodeText,
  encodeDraft,
  formatSize,
  isTextSide,
  mergeExtensions,
  nonOverlapping,
} from './conflict-comparison';

type Choice = ConflictResolution['choice'];

const CHOICE_LABELS: Record<Choice, I18N> = {
  manual: I18N.SYNC_SAVE_RESULT,
  local: I18N.SYNC_USE_LOCAL,
  remote: I18N.SYNC_USE_REMOTE,
  both: I18N.SYNC_BOTH,
};
const SIDE_LABELS = { local: I18N.SYNC_LOCAL_SNAPSHOT, remote: I18N.SYNC_REMOTE_SNAPSHOT };
const NOTES: [I18N, (review: ConflictReview) => boolean][] = [
  [I18N.SYNC_REPLICA, (review) => review.replica],
  [I18N.SYNC_DECIDED, (review) => review.decided],
  [I18N.SYNC_BINARY, (review) => !review.text],
];

const props = defineProps<{ review: ConflictReview }>();
const { t } = useI18n();
const sync = api.core.useSync();
const modal = api.ui.useModal();
const current = shallowRef(props.review);
const result = ref(decodeText(props.review.local));
const choice = ref<Choice>();
const status = ref<I18N | undefined>(props.review.offline ? I18N.SYNC_OFFLINE : undefined);
const remaining = ref(0);
const separable = ref(0);
let editorView: EditorView | undefined;

const editable = computed(
  () => current.value.text && !current.value.decided && !current.value.offline,
);
const ancestor = computed(() =>
  isPresent(current.value.base) ? decodeText(current.value.base) : undefined,
);
const busy = computed(() => status.value === I18N.SYNC_PENDING);
const disabled = computed(
  () => busy.value || current.value.offline || status.value === I18N.SYNC_REFRESH,
);
const notes = computed(() =>
  NOTES.filter(([, applies]) => applies(current.value)).map(([note]) => note),
);
const choices = computed(() =>
  [
    editable.value && 'manual',
    !current.value.decided && 'local',
    'remote',
    current.value.both && 'both',
  ].filter((option): option is Choice => !!option),
);
const sides = computed(() =>
  (['local', 'remote'] as const).map((name) => {
    const bytes = current.value[name];
    const text = isTextSide(bytes) ? decodeText(bytes) : undefined;
    return { name, text, summary: bytes ? formatSize(bytes.length) : t(I18N.SYNC_REMOVED) };
  }),
);

const track = (view: EditorView, recount: boolean) => {
  editorView = view;
  remaining.value = countChunks(view.state);
  if (!recount) return;
  const text = ancestor.value;
  separable.value = isPresent(text) ? nonOverlapping(view.state, text).length : 0;
};
const merge = computed(() =>
  mergeExtensions({
    original: decodeText(current.value.remote),
    editable: editable.value,
    labels: { accept: t(I18N.SYNC_USE_LOCAL_CHANGE), reject: t(I18N.SYNC_USE_REMOTE_CHANGE) },
    locked: () => busy.value,
    onChange: track,
  }),
);
const applySeparable = () => {
  const text = ancestor.value;
  if (editorView && isPresent(text) && !busy.value) applyNonOverlapping(editorView, text);
};

const refresh = async () => {
  status.value = I18N.SYNC_PENDING;
  const next = await to(sync.inspectConflict)(current.value.id);
  if (next.isErr() || next.value.binding !== current.value.binding) {
    status.value = I18N.SYNC_FAILED;
    return;
  }
  if (result.value === decodeText(current.value.local)) result.value = decodeText(next.value.local);
  current.value = next.value;
  status.value = next.value.offline ? I18N.SYNC_OFFLINE : undefined;
};
const confirm = async (accepted?: boolean) => {
  const selected = choice.value;
  choice.value = undefined;
  if (!accepted || !selected || disabled.value) return;
  status.value = I18N.SYNC_PENDING;
  const { id, token, local } = current.value;
  const draft = selected === 'manual' ? encodeDraft(result.value, local) : undefined;
  const resolved = await to(sync.resolveConflict)({ id, token, choice: selected, draft });
  if (resolved.isErr()) {
    status.value = resolved.error instanceof SyncReplanError ? I18N.SYNC_REFRESH : I18N.SYNC_FAILED;
    return;
  }
  api.core.useNotifications().notify({ level: 'info', message: I18N.SYNC_SAVED });
  modal.close();
};
</script>

<style scoped lang="scss">
.conflict-review {
  .path {
    font-weight: bold;
    overflow-wrap: anywhere;
  }

  .note {
    color: var(--fg-muted);
  }

  .legend {
    flex-wrap: wrap;
    font-size: var(--font-size-sm);
  }

  .removed {
    color: var(--red);
  }

  .added {
    color: var(--green);
  }

  .editor {
    height: calc(var(--modal-max-height) / 2);
    overflow: hidden;
    border-radius: var(--card-radius);
  }

  .editor :deep(.cm-deletedChunk del) {
    text-decoration: line-through;
  }

  .editor :deep(.cm-changedText) {
    text-decoration: underline;
  }

  .editor :deep(.cm-deletedChunk .cm-chunkButtons) {
    position: static;
    display: flex;
    justify-content: flex-end;
    gap: var(--gap-sm);
    padding: var(--padding-sm) 0;
  }

  .editor :deep(.cm-chunkButtons button) {
    min-height: var(--menu-item-height-sm);
    padding: 0 var(--btn-action-padding);
    border: 1px solid var(--border);
    border-radius: var(--btn-action-radius);
    background: var(--bg-alt);
    color: var(--fg);
    font: inherit;
    cursor: pointer;
  }
}
</style>
