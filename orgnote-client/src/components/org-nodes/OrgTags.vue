<template>
  <app-flex ref="tagList" inline start class="org-tags" :class="{ wrap }" gap="sm">
    <component :is="editable ? ContextMenu : 'span'" class="badges" :actions="editActions">
      <app-badge
        v-for="tag in visibleTags"
        :key="tag"
        class="org-tag"
        :class="{ clickable }"
        color="accent"
        :size="badgeSize"
        :role="clickable ? 'button' : 'status'"
        :tabindex="clickable ? 0 : undefined"
        @click="onTagClick(tag)"
        @keydown.enter.space.prevent.stop="onTagClick(tag)"
      >
        {{ tag }}
      </app-badge>
      <app-badge v-if="overflowCount > 0" class="overflow-badge" color="accent" :size="badgeSize">
        +{{ overflowCount }}
      </app-badge>
    </component>
    <action-button
      v-if="editable"
      class="edit-tags"
      icon="sym_o_add_circle"
      size="sm"
      color="accent"
      :aria-label="t(I18N.EDIT_TAGS)"
      :title="t(I18N.EDIT_TAGS)"
      @click.stop="editTags"
    />
  </app-flex>
</template>

<script lang="ts" setup>
import type { EditorView } from '@codemirror/view';
import { NodeType, type OrgNode } from 'orgnote-api/parser';
import { isFileTagsKeyword } from 'src/extensions/org-keyword-overlay/utils';
import { DefaultCommands, I18N, type StyleSize } from 'orgnote-api';
import { api } from 'src/boot/api';
import AppBadge from 'src/components/AppBadge.vue';
import AppFlex from 'src/components/AppFlex.vue';
import ActionButton from 'src/components/ActionButton.vue';
import ContextMenu from 'src/components/ContextMenu.vue';
import { computed, toRaw, useTemplateRef } from 'vue';
import { useI18n } from 'vue-i18n';

const { t } = useI18n();
const tagList = useTemplateRef<InstanceType<typeof AppFlex>>('tagList');

const emit = defineEmits<{ tagClick: [tag: string] }>();

const props = withDefaults(
  defineProps<{
    node?: OrgNode;
    editorView?: EditorView;
    readonly?: boolean;
    tags?: string[];
    clickable?: boolean;
    wrap?: boolean;
    badgeSize?: StyleSize;
    maxVisible?: number;
    searchOnClick?: boolean;
  }>(),
  {
    clickable: true,
    wrap: true,
    badgeSize: 'sm',
    searchOnClick: true,
  },
);

const rawTags = computed<string[]>(() => {
  if (props.tags?.length) return props.tags;
  return props.node?.children?.filter((n) => n.is(NodeType.Text)).map((n) => n.value ?? '') ?? [];
});

const visibleTags = computed(() =>
  props.maxVisible !== undefined ? rawTags.value.slice(0, props.maxVisible) : rawTags.value,
);

const overflowCount = computed(() =>
  props.maxVisible !== undefined ? Math.max(0, rawTags.value.length - props.maxVisible) : 0,
);

const editable = computed(() => {
  const view = toRaw(props.editorView);
  if (!props.clickable || !view || props.readonly || view.state.readOnly) return false;
  const parent = props.node?.parent;
  return parent && (parent.is(NodeType.Title) || isFileTagsKeyword(parent));
});

const editTags = () => {
  const view = toRaw(props.editorView);
  const element = tagList.value?.$el;
  if (!view || !(element instanceof HTMLElement) || !view.contentDOM.contains(element)) return;
  if (view !== api.core.useEditor().activeContext?.editorViewGetter()) return;
  const headlineTagPosition = props.node?.parent?.is(NodeType.Title)
    ? view.posAtDOM(element)
    : undefined;
  return api.core.useCommands().execute(DefaultCommands.EDITOR_INSERT_TAG, { headlineTagPosition });
};

const editActions = computed(() =>
  editable.value ? [{ title: t(I18N.EDIT_TAGS), icon: 'sym_o_tag', handler: editTags }] : undefined,
);

const onTagClick = (tag: string) => {
  if (!props.clickable) return;
  emit('tagClick', tag);
  if (props.searchOnClick)
    api.core.useCommands().execute(DefaultCommands.SEARCH, { searchText: tag });
};
</script>

<style lang="scss" scoped>
.org-tag {
  white-space: nowrap;

  &.clickable {
    cursor: pointer;
  }
}

.org-tags {
  max-width: 100%;

  .badges {
    display: contents;
  }

  @include desktop {
    @media (hover: hover) and (pointer: fine) {
      &:not(:hover):not(:focus-within) .edit-tags {
        opacity: 0;
      }
    }
  }

  &.wrap {
    flex-wrap: wrap;
  }
}
</style>
