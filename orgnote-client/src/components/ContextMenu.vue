<template>
  <div
    v-context-hold="contextHoldBinding"
    class="context-menu-trigger"
    @contextmenu.stop.prevent="handleContextMenu"
  >
    <slot :open="open" :isOpen="isOpen" />
    <q-menu
      v-if="!disabled && !desktopBelow"
      ref="qMenuRef"
      class="context-menu"
      context-menu
      @before-show="isOpen = true"
      @before-hide="isOpen = false"
      @keydown.esc.stop="close"
    >
      <menu-list :actions="actions" :data="data" @close="close" />
    </q-menu>
  </div>
</template>

<script lang="ts" setup>
import { QMenu } from 'quasar';
import { computed, ref } from 'vue';
import type { MenuAction, MenuGroup } from 'orgnote-api';
import MenuList from './MenuList.vue';
import { api } from 'src/boot/api';
import { vContextHold } from 'src/directives/context-hold';

const props = defineProps<{
  group?: MenuGroup;
  actions?: MenuAction[];
  data?: unknown;
  disabled?: boolean;
}>();

const emit = defineEmits<{
  open: [];
}>();

const qMenuRef = ref<InstanceType<typeof QMenu>>();

const contextMenuStore = api.ui.useContextMenu();
const { desktopBelow } = api.ui.useScreenDetection();
const modal = api.ui.useModal();

const isOpen = ref(false);
const actions = computed(() =>
  props.group ? contextMenuStore.getContextMenuActions(props.group) : (props.actions ?? []),
);

const openMobileMenu = async () => {
  if (isOpen.value || props.disabled) return;
  emit('open');
  isOpen.value = true;
  await modal.open(MenuList, {
    mini: true,
    position: 'bottom',
    noBodyPadding: true,
    keepParentMounted: true,
    modalProps: { actions: actions.value, data: props.data },
    modalEmits: { close: () => modal.close() },
  });
  isOpen.value = false;
};

const handleContextMenu = () => {
  if (props.disabled) return;
  if (desktopBelow.value) return openMobileMenu();
  emit('open');
};

const open = () => {
  handleContextMenu();
  qMenuRef.value?.show();
};

const close = () => {
  qMenuRef.value?.hide();
};

const contextHoldBinding = computed(() => ({
  enabled: desktopBelow.value && !props.disabled,
  onHold: openMobileMenu,
}));

defineExpose({ open, close });
</script>

<style lang="scss" scoped>
.context-menu-trigger {
  display: contents;
  @include interactive-no-select;
}
</style>
