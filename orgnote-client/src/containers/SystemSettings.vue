<template>
  <app-flex column start align-start gap="sm" full-width>
    <menu-group>
      <command-menu-item :command="I18N.CLEAR_SYNC_CACHE" />
    </menu-group>
    <app-description :text="I18N.CLEAR_SYNC_CACHE_DESCRIPTION" padded />
    <app-description :text="I18N.RESTORE_PREVIEW_REQUIRED" padded />
    <menu-group>
      <command-menu-item :command="I18N.CLEAR_ALL_LOCAL_DATA" type="danger" />
    </menu-group>
    <app-description :text="I18N.REMOVE_LOCAL_DATA_DESCRIPTION" padded />
  </app-flex>
</template>

<script lang="ts" setup>
import { I18N } from 'orgnote-api';
import AppDescription from 'src/components/AppDescription.vue';
import AppFlex from 'src/components/AppFlex.vue';
import MenuGroup from 'src/components/MenuGroup.vue';
import CommandMenuItem from './CommandMenuItem.vue';
</script>
