<template>
  <container-layout
    v-if="currentPane"
    class="pane-container"
    :class="{ 'edge-right': isRightEdgePane && !opened, 'edge-bottom': isBottomEdgePane }"
    :body-scroll="false"
    @pointerdown.capture="handlePaneClick"
    @click="handlePaneClick"
  >
    <template #header>
      <nav-tabs
        v-if="tabletAbove"
        :active-tab-id="activeTabId"
        :tab-drag-active="pane.isDraggingTab"
        @tab-drop="handleStripDrop"
      >
        <template #navigation>
          <action-button
            icon="keyboard_arrow_left"
            color="fg-muted"
            :disabled="!canGoBack"
            @click="handleNavigation('back')"
          />
          <action-button
            icon="keyboard_arrow_right"
            color="fg-muted"
            :disabled="!canGoForward"
            @click="handleNavigation('forward')"
          />
        </template>
        <context-menu
          v-for="tab of tabs"
          :key="tab.id"
          group="tab"
          :data="tabFileActionDataMap[tab.id]"
          :disabled="!tabFileActionDataMap[tab.id]"
          @open="handleTabSelect(tab.id)"
        >
          <nav-tab
            @click="handleTabSelect(tab.id)"
            @close="handleTabClose(tab.id)"
            @dragstart="handleDragStart"
            @dragend="handleDragEnd"
            icon="description"
            :active="isTabActive(tab.id)"
            :tab-id="tab.id"
            :pane-id="props.paneId"
          >
            {{ generateTabTitle(tab.router.currentRoute.value) || tab.title }}
          </nav-tab>
        </context-menu>
        <template #actions>
          <command-action-button
            :command="DefaultCommands.NEW_TAB"
            :data="{ paneId: props.paneId }"
          />
        </template>
        <template v-if="isTopRightPane" #right-actions>
          <command-action-button
            v-if="!opened"
            :command="DefaultCommands.TOGGLE_RIGHT_SIDEBAR"
          />
        </template>
      </nav-tabs>
    </template>

    <template #body>
      <div class="pane-body">
        <ScopedRouterView v-if="resolvedRouter" :router="resolvedRouter" :key="activeTabId || ''" />
        <drop-zone-overlay
          :visible="pane.isDraggingTab"
          v-model:active-zone="currentDropZone"
          @drop="handleZoneDrop"
        />
      </div>
    </template>
  </container-layout>
</template>

<script lang="ts" setup>
import { DefaultCommands } from 'orgnote-api';
import { type Tab } from 'orgnote-api';
import { api } from 'src/boot/api';
import ActionButton from 'src/components/ActionButton.vue';
import NavTab from 'src/components/NavTab.vue';
import NavTabs from 'src/components/NavTabs.vue';
import DropZoneOverlay from 'src/components/DropZoneOverlay.vue';
import CommandActionButton from 'src/containers/CommandActionButton.vue';
import { generateTabTitle } from 'src/utils/generate-tab-title';
import { computed, provide, shallowRef, watch } from 'vue';
import type { Router } from 'vue-router';

import ScopedRouterView from 'src/components/ScopedRouterView.vue';
import { TAB_ROUTER_KEY } from 'src/constants/context-providers';
import { storeToRefs } from 'pinia';
import ContainerLayout from 'src/components/ContainerLayout.vue';
import { useTabHistory } from 'src/composables/use-tab-history';
import ContextMenu from 'src/components/ContextMenu.vue';
import { useTabContextMenu } from 'src/composables/use-tab-context-menu';
import { usePaneTabDrop } from 'src/composables/use-pane-tab-drop';
import { isPaneOnEdge } from 'src/utils/layout-adjacency';

const props = defineProps<{
  paneId: string;
}>();

const { tabletAbove } = api.ui.useScreenDetection();
const pane = api.core.usePane();
const layout = api.core.useLayout();

const currentPane = computed(() => {
  const paneRef = pane.panes?.[props.paneId];
  return paneRef?.value;
});

const tabs = computed((): Tab[] => {
  if (!currentPane.value) return [];
  return Object.values(currentPane.value.tabs.value);
});

const activeTab = computed<Tab | undefined>(() => {
  const tabId = currentPane.value?.activeTabId;
  return currentPane.value?.tabs.value[tabId!];
});

const activeTabId = computed(() => {
  const id = currentPane.value?.activeTabId;
  return id;
});

const isPaneActive = computed(() => {
  return pane.activePaneId === props.paneId;
});

const isSinglePane = computed(() => Object.keys(pane.panes).length === 1);

const isRightEdgePane = computed(
  () => isSinglePane.value || isPaneOnEdge(layout.layout, props.paneId, 'right'),
);

const isBottomEdgePane = computed(
  () => isSinglePane.value || isPaneOnEdge(layout.layout, props.paneId, 'bottom'),
);

const isTopRightPane = computed(
  () =>
    isSinglePane.value ||
    (isRightEdgePane.value && isPaneOnEdge(layout.layout, props.paneId, 'top')),
);

const isTabActive = (tabId: string): boolean => {
  return tabId === activeTabId.value && isPaneActive.value;
};

const handlePaneClick = () => {
  if (!currentPane.value) return;
  if (pane.activePaneId !== currentPane.value.id) {
    pane.setActivePane(currentPane.value.id);
  }
};

const handleTabSelect = (tabId: string) => {
  if (!currentPane.value) return;
  pane.selectTab(currentPane.value.id, tabId);
};

const handleTabClose = (tabId: string) => {
  if (!currentPane.value) return;
  pane.closeTab(currentPane.value.id, tabId);
};

const tabFileActionDataMap = useTabContextMenu(tabs);

const { currentDropZone, handleDragStart, handleDragEnd, handleZoneDrop, handleStripDrop } =
  usePaneTabDrop(() => props.paneId, tabs);

const tabRouter = shallowRef<Router | undefined>();
const resolvedRouter = computed(() => tabRouter.value as Router | undefined);

const initTabRouter = () => {
  const tab = activeTab.value;
  if (!tab?.router) {
    tabRouter.value = undefined;
    return;
  }
  tabRouter.value = tab.router;
};

initTabRouter();

watch(activeTab, initTabRouter, { immediate: true });

provide(TAB_ROUTER_KEY, tabRouter);

const { canGoBack, canGoForward, handleNavigation } = useTabHistory(tabRouter);


const { opened } = storeToRefs(api.ui.useRightSidebar());
</script>

<style lang="scss" scoped>
.pane-container {
  position: relative;
  background: var(--nav-tabs-bg);

  @include tablet-above {
    &.edge-right {
      padding-right: var(--content-edge-gap);
    }

    &.edge-bottom {
      padding-bottom: var(--content-edge-gap);
    }
  }
}

.pane-body {
  @include fit;

  & {
    position: relative;
    background: var(--bg);
  }

  @include tablet-above {
    overflow: hidden;
    border-radius: var(--border-radius-md);
  }
}
</style>
