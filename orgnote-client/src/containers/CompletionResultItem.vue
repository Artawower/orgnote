<template>
  <app-flex
    class="group-title"
    v-if="'groupTitle' in item"
    direction="row"
    justify="center"
    align="center"
  >
    {{ item.groupTitle }}
  </app-flex>
  <app-flex
    v-else
    class="completion-item"
    :class="{ selected: selected ?? false }"
    :role="multiple ? 'checkbox' : undefined"
    :aria-checked="checked"
    :tabindex="multiple ? 0 : undefined"
    @keydown.space.self.prevent="multiple && selectCandidate()"
    @keydown.enter.self.prevent="multiple && selectCandidate()"
    row
    start
    align-center
    @click="selectCandidate"
  >
    <app-icon
      v-if="multiple"
      class="selection-icon"
      :name="checked ? 'check_box' : 'check_box_outline_blank'"
      :color="checked ? 'accent' : 'fg-muted'"
    />
    <component
      :is="itemRenderer"
      :candidate="item"
      :index="candidateIndex"
      :selected="selected ?? false"
      :search-query="searchQuery"
      :on-select="selectCandidate"
    />
  </app-flex>
</template>

<script lang="ts" setup>
import { computed } from 'vue';
import { api } from 'src/boot/api';
import type { GroupedCompletionCandidate } from 'src/models/grouped-completion-candidate';
import type { CompletionItemRenderer } from 'orgnote-api';
import AppFlex from 'src/components/AppFlex.vue';
import AppIcon from 'src/components/AppIcon.vue';
import CompletionResultDefaultItem from 'src/containers/CompletionResultDefaultItem.vue';

const props = defineProps<{
  item: GroupedCompletionCandidate;
  selected?: boolean;
  index: number;
}>();

const emit = defineEmits<{
  select: [];
}>();

const completion = api.core.useCompletion();

const multiple = computed(() => completion.activeCompletion?.multiple);
const checked = computed(() =>
  'groupTitle' in props.item ? undefined : multiple.value?.isChecked(props.item.data),
);

const candidateIndex = computed(() => {
  if ('groupTitle' in props.item) {
    return props.index;
  }

  return props.item.index ?? props.index;
});

const itemRenderer = computed<CompletionItemRenderer>(
  () => completion.activeCompletion?.itemRenderer ?? CompletionResultDefaultItem,
);

const searchQuery = computed(() => completion.activeCompletion?.searchQuery ?? '');

const applyCandidateToInput = (index: number) => {
  const activeCompletion = completion.activeCompletion;
  if (!activeCompletion) {
    return;
  }

  const candidate = activeCompletion.candidates?.[index];
  if (!candidate) {
    return;
  }

  activeCompletion.selectedCandidateIndex = index;

  if (activeCompletion.type === 'choice') {
    candidate.commandHandler?.(candidate.data);
    emit('select');
    return;
  }

  completion.acceptAutocomplete();
  emit('select');
};

const selectCandidate = () => applyCandidateToInput(candidateIndex.value);
</script>

<style lang="scss" scoped>
.completion-item {
  & {
    @include fit;
    @include interactive-no-select;
    cursor: pointer;
    border-radius: var(--completion-item-radius);
    box-sizing: border-box;
    overflow: hidden;
  }

  .selection-icon {
    flex-shrink: 0;
    margin-inline-start: var(--completion-item-padding);
  }

  &.selected {
    background: color-mix(in srgb, var(--fg), var(--bg) 90%);
  }

  @include hover {
    background: color-mix(in srgb, var(--fg), var(--bg) 90%);
  }

  &:active {
    background: color-mix(in srgb, var(--fg), var(--bg) 90%);
  }
}

.group-title {
  & {
    height: 100%;
    font-weight: bold;
    color: var(--fg-muted);
    background: var(--bg-elevated);
    @include interactive-no-select;
  }
}
</style>
