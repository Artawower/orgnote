<template>
  <app-flex class="review-header" row between align-center gap="sm">
    <h1 class="title" :title="path" dir="auto">{{ getFileName(path) }}</h1>
    <context-menu v-slot="{ open, isOpen }" class="actions" :actions="actions" :disabled="disabled">
      <action-button
        icon="more_vert"
        :aria-label="t(I18N.OPEN_FILE_ACTIONS)"
        :aria-expanded="isOpen"
        aria-haspopup="menu"
        :disabled="disabled"
        @click="open"
      />
    </context-menu>
  </app-flex>
</template>

<script setup lang="ts">
import { useI18n } from 'vue-i18n';
import { I18N, type MenuAction } from 'orgnote-api';
import { getFileName } from 'orgnote-api/utils';
import ActionButton from 'src/components/ActionButton.vue';
import AppFlex from 'src/components/AppFlex.vue';
import ContextMenu from 'src/components/ContextMenu.vue';

defineProps<{ path: string; actions: MenuAction[]; disabled: boolean }>();
const { t } = useI18n();
</script>

<style scoped lang="scss">
.review-header {
  min-width: 0;
  flex: 1;

  .title {
    @include overflow-ellipsis;
  }

  .actions {
    display: inline-flex;
    flex: none;
  }
}
</style>
