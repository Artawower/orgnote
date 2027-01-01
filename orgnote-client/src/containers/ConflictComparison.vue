<template>
  <app-flex class="conflict-review" column start align-stretch gap="sm">
    <span v-for="note in notes" :key="note" class="note">{{ t(note) }}</span>
    <span v-if="status" role="status">{{ t(status) }}</span>
    <confirmation-modal
      v-if="choice"
      :title="CHOICE_LABELS[choice]"
      :message="I18N.SYNC_PUBLISH"
      :resolver="confirm"
    />
    <template v-if="current.text">
      <app-flex class="legend" row between align-center gap="sm">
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
      <card-wrapper
        v-for="side in sides"
        :key="side.name"
        :class="{ preview: side.text !== undefined }"
        padding
      >
        <app-flex full-height column start align-stretch gap="sm">
          <strong>{{ t(SIDE_LABELS[side.name]) }}</strong>
          <div v-if="side.text !== undefined" class="editor">
            <source-code-editor :model-value="side.text" readonly />
          </div>
          <span v-else class="note">{{ side.summary }}</span>
        </app-flex>
      </card-wrapper>
    </template>
  </app-flex>
</template>

<script setup lang="ts">
import { computed, h, onMounted, ref, shallowRef } from 'vue';
import { useI18n } from 'vue-i18n';
import type { EditorView } from '@codemirror/view';
import {
  I18N,
  SyncReplanError,
  type ConflictReview,
  type ConflictResolution,
  type MenuAction,
} from 'orgnote-api';
import { isPresent, to } from 'orgnote-api/utils';
import { api } from 'src/boot/api';
import ConflictComparisonHeader from './ConflictComparisonHeader.vue';
import AppFlex from 'src/components/AppFlex.vue';
import CardWrapper from 'src/components/CardWrapper.vue';
import ConfirmationModal from 'src/components/ConfirmationModal.vue';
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
    labels: {
      scope: t(I18N.SYNC_THIS_BLOCK),
      accept: t(I18N.SYNC_USE_LOCAL_CHANGE),
      reject: t(I18N.SYNC_USE_REMOTE_CHANGE),
    },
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

const actions = computed<MenuAction[]>(() => [
  ...(editable.value && separable.value
    ? [{ title: t(I18N.SYNC_APPLY_NON_OVERLAPPING), handler: applySeparable }]
    : []),
  ...choices.value.map((option) => ({
    title: t(CHOICE_LABELS[option]),
    disabled: disabled.value,
    handler: () => (choice.value = option),
  })),
  { title: t(I18N.REFRESH), handler: refresh },
  { title: t(I18N.CANCEL), handler: () => modal.close() },
]);

onMounted(() => {
  modal.updateConfig({
    headerTitleComponent: () =>
      h(ConflictComparisonHeader, {
        path: current.value.path,
        actions: actions.value,
        disabled: busy.value || !!choice.value,
      }),
  });
});
</script>

<style scoped lang="scss">
.conflict-review {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  line-height: var(--line-height-sm);

  > :not(.editor) {
    padding-inline: var(--modal-padding);
  }

  .note {
    font-size: var(--font-size-sm);
  }

  .legend {
    flex-wrap: wrap;
    font-size: var(--font-size-sm);
  }

  .removed,
  .editor :deep(.cm-chunkButtons button.reject),
  .editor :deep(.cm-deletedLine::before) {
    color: color-mix(in srgb, var(--red) 35%, var(--fg));
  }

  .added,
  .editor :deep(.cm-chunkButtons button.accept),
  .editor :deep(.cm-changedLine::before) {
    color: color-mix(in srgb, var(--green) 35%, var(--fg));
  }

  .preview,
  .editor {
    flex: 1 0 calc(3 * var(--control-height-touch));
  }

  .editor {
    --code-font-size: var(--font-size-md);
    overflow: hidden;
  }

  .preview .editor {
    flex-basis: 0;
  }

  .editor :deep(.cm-scroller),
  .editor :deep(.cm-content) {
    padding: 0;
  }

  .editor :deep(.cm-gutters .cm-foldGutter) {
    width: 0;
    overflow: hidden;
  }

  .editor :deep(.cm-merge-b .cm-line),
  .editor :deep(.cm-deletedChunk) {
    padding-left: 1em;
  }

  .editor :deep(.cm-deletedLine::before),
  .editor :deep(.cm-changedLine::before) {
    position: absolute;
    margin-left: -1em;
  }

  .editor :deep(.cm-deletedLine::before) {
    content: '−';
  }

  .editor :deep(.cm-changedLine::before) {
    content: '+';
  }

  .editor :deep(.cm-merge-b .cm-changedText) {
    background: color-mix(in srgb, var(--green) 18%, transparent);
  }

  .editor :deep(.cm-deletedChunk .cm-deletedText) {
    background: color-mix(in srgb, var(--red) 18%, transparent);
  }

  .editor :deep(.cm-deletedChunk .cm-chunkButtons) {
    position: static;
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--gap-xs);
    color: var(--fg);
    font-family: var(--main-font-family);
    font-size: var(--font-size-sm);
    white-space: normal;
  }

  .editor :deep(.cm-chunkButtons > span) {
    display: contents;
  }

  .editor :deep(.cm-chunkButtons button) {
    min-height: var(--menu-item-height-sm);
    margin: 0;
    padding: var(--button-sm-padding);
    border: none;
    background: transparent;
    font: inherit;
    font-weight: var(--font-weight-semibold);
    cursor: pointer;
    text-decoration: underline color-mix(in srgb, currentColor 45%, transparent);
    text-underline-offset: var(--padding-sm);

    &:hover,
    &:focus-visible {
      text-decoration-color: currentColor;
    }
  }
}
</style>
