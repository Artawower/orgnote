<template>
  <tab-overview-mobile @selected="modal.close" />
</template>

<script lang="ts" setup>
import { api } from 'src/boot/api';
import TabOverviewMobile from './TabOverviewMobile.vue';
import { watch } from 'vue';

const modal = api.ui.useModal();

const { tabletAbove } = api.ui.useScreenDetection();

watch(tabletAbove, (isTabletAbove) => {
  if (!isTabletAbove) {
    return;
  }
  modal.close();
});
</script>
