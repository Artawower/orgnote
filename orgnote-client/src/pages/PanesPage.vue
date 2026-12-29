<template>
  <page-wrapper centered>
    <template v-if="layout">
      <layout-renderer v-if="tabletAbove" :layout="layout">
        <template #default="{ paneId }">
          <app-pane :pane-id="paneId" />
        </template>
      </layout-renderer>
      <app-pane v-else-if="activePaneId" :pane-id="activePaneId" />
    </template>
  </page-wrapper>
</template>

<script lang="ts" setup>
import PageWrapper from 'src/components/PageWrapper.vue';
import AppPane from './AppPane.vue';
import LayoutRenderer from 'src/components/LayoutRenderer.vue';
import { storeToRefs } from 'pinia';
import { api } from 'src/boot/api';

const layoutManager = api.core.useLayout();
const paneManager = api.core.usePane();
const { activePaneId } = storeToRefs(paneManager);
const { layout } = storeToRefs(layoutManager);
const { tabletAbove } = api.ui.useScreenDetection();
</script>

<style lang="scss" scoped>
.panes-page {
  @include fit();
}
</style>
