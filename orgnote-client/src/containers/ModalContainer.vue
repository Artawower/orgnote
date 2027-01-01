<template>
  <modal-dialog
    v-for="dialog in visibleModals"
    :key="dialog.id"
    :modal-data="dialog"
    :inactive="dialog !== modals.at(-1)"
  />
</template>

<script lang="ts" setup>
import { computed, watch } from 'vue';
import { defaultDocument, useScrollLock } from '@vueuse/core';
import { storeToRefs } from 'pinia';
import { api } from 'src/boot/api';
import ModalDialog from './ModalDialog.vue';
import { KEYBINDING_CONTEXTS } from 'orgnote-api';

const { modals } = storeToRefs(api.ui.useModal());
const keybindings = api.core.useKeybindings();

const syncModalContext = (newLen: number, oldLen = 0): void => {
  const delta = newLen - oldLen;
  const action = delta > 0 ? keybindings.pushContext : keybindings.popContext;
  Array.from({ length: Math.abs(delta) }).forEach(() => action(KEYBINDING_CONTEXTS.MODAL));
};

watch(() => modals.value.length, syncModalContext);

const bodyScrollLocked = useScrollLock(defaultDocument?.body);
watch(
  () => modals.value.length > 0,
  (open) => (bodyScrollLocked.value = open),
  { immediate: true },
);

const visibleModals = computed(() => {
  const stack = modals.value;
  let first = stack.length - 1;
  while (first > 0 && stack[first]?.config?.keepParentMounted) first--;
  return stack.slice(first);
});
</script>
