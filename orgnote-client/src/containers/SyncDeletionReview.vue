<template>
  <div class="sync-deletion-review">
    <p v-for="{ path, localHash } in held" :key="path">
      {{ t(localHash ? I18N.DELETE_SYNC_LOCAL : I18N.DELETE_SYNC_REMOTE) }}
      <bdi class="path">{{ displayPath(path) }}</bdi>
    </p>
    <confirmation-modal :message="I18N.SYNC_FILES_DESCRIPTION" :resolver="resolver" />
  </div>
</template>

<script lang="ts" setup>
import { I18N, type PlannedDeletion } from 'orgnote-api';
import { useI18n } from 'vue-i18n';
import ConfirmationModal from 'src/components/ConfirmationModal.vue';

defineProps<{
  held: readonly PlannedDeletion[];
  resolver: (confirmed?: boolean) => void;
}>();

const { t } = useI18n({ useScope: 'global' });

const invisiblePathCharacters = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu;

// Paths render as text, never as translation keys, so they can't leak into missing-key logs.
const displayPath = (path: string) =>
  JSON.stringify(path).replace(
    invisiblePathCharacters,
    (char) => `\\u{${char.codePointAt(0)?.toString(16)}}`,
  );
</script>

<style lang="scss" scoped>
.path {
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
</style>
