<template>
  <span class="org-text">{{ node.value ?? node.rawValue }}</span>
</template>

<script setup lang="ts">
import type { OrgNode } from 'orgnote-api/parser';
import { toRef } from 'vue';

const props = defineProps<{
  node: OrgNode;
}>();

const node = toRef(props, 'node');
</script>
