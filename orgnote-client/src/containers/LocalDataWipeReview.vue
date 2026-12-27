<template>
  <div class="local-data-wipe-review">
    <p>{{ t(I18N.REMOVE_LOCAL_DATA_DESCRIPTION) }}</p>
    <ul v-if="risks.length" class="risks">
      <li v-for="{ label, count } in risks" :key="label">{{ t(label) }}: {{ count }}</li>
    </ul>
    <p v-if="summary.unknown" class="storage">{{ t(I18N.LOCAL_WIPE_UNKNOWN) }}</p>
    <p>{{ t(I18N.LOCAL_WIPE_OTHER_TABS) }}</p>
    <p class="storage">
      {{ t(summary.appStorage ? I18N.LOCAL_WIPE_APP_STORAGE : I18N.LOCAL_WIPE_EXTERNAL_VAULT) }}
    </p>
    <confirmation-modal :message="I18N.PURGE_DATA_WARNING" :resolver="resolver" />
  </div>
</template>

<script lang="ts" setup>
import { computed } from 'vue';
import { I18N } from 'orgnote-api';
import { useI18n } from 'vue-i18n';
import ConfirmationModal from 'src/components/ConfirmationModal.vue';
import type { LocalDataSummary } from 'src/commands/clear-local-data';

const props = defineProps<{
  summary: LocalDataSummary;
  resolver: (confirmed?: boolean) => void;
}>();

const { t } = useI18n({ useScope: 'global' });

const risks = computed(() =>
  [
    { label: I18N.LOCAL_WIPE_UNSAVED, count: props.summary.unsaved },
    { label: I18N.LOCAL_WIPE_UNSYNCED, count: props.summary.unsynced },
    { label: I18N.LOCAL_WIPE_CONFLICTS, count: props.summary.conflicts },
    { label: I18N.LOCAL_WIPE_HELD, count: props.summary.held },
    { label: I18N.LOCAL_WIPE_PARKED, count: props.summary.parkedAppNotes },
  ].filter(({ count }) => count > 0),
);
</script>

<style lang="scss" scoped>
.risks {
  margin: 0;
  padding-left: var(--padding-lg);
}

.storage {
  font-weight: bold;
}
</style>
