<template>
  <div class="org-quote-wrapper">
    <blockquote class="org-quote">
      <content-renderer v-if="quoteBody" :node="quoteBody" />
    </blockquote>
  </div>
</template>

<script setup lang="ts">
import { NodeType, type OrgNode } from 'orgnote-api/parser';
import { computed } from 'vue';
import ContentRenderer from 'src/components/ContentRenderer.vue';

const props = defineProps<{
  node: OrgNode;
  nodeGetter?: () => OrgNode;
}>();

const currentNode = computed(() => props.nodeGetter?.() ?? props.node);
const quoteBody = computed(() =>
  currentNode.value?.children.find((child) => child.is(NodeType.BlockBody)),
);
</script>

<style scoped lang="scss">
.org-quote-wrapper {
  padding-left: var(--editor-line-left-padding);
}

.org-quote {
  display: block;
  border-left: 3px solid var(--accent);
  padding-left: var(--padding-lg);
  margin: 0;
  font-style: italic;
}
</style>
