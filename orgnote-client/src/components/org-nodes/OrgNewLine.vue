<template>
  <br v-if="showNewLine" />
</template>

<script setup lang="ts">
import { computed } from 'vue';
import { NodeType, type OrgNode } from 'orgnote-api/parser';

const props = defineProps<{
  node: OrgNode;
}>();

const isBlankText = (node: OrgNode): boolean => node.is(NodeType.Text) && !node.value?.trim();

const previousContent = (node: OrgNode): OrgNode | undefined => {
  let previous = node.prev;
  while (previous && isBlankText(previous)) previous = previous.prev;
  return previous;
};

const showNewLine = computed(
  () =>
    !previousContent(props.node)?.is(NodeType.LineBreak) &&
    props.node.prev?.isNot(NodeType.NewLine, NodeType.Keyword, NodeType.Property) &&
    props.node.parent?.isNot(NodeType.PropertyDrawer, NodeType.QuoteBlock),
);
</script>
