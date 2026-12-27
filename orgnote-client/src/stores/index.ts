import { defineStore } from '@quasar/app-vite/wrappers';
import { createPersistedState } from 'pinia-plugin-persistedstate';
import { persistedStoreKey } from './persisted-store-key';
import type { OrgNoteApi } from 'orgnote-api';
import { createPinia } from 'pinia';

declare module 'pinia' {
  export interface PiniaCustomProperties {
    readonly api: OrgNoteApi;
  }
}

export default defineStore(({ ssrContext }) => {
  const pinia = createPinia();

  if (!ssrContext) {
    pinia.use(createPersistedState({ key: persistedStoreKey }));
  }

  return pinia;
});
