import { createPinia, defineStore, setActivePinia } from 'pinia';
import { createPersistedState } from 'pinia-plugin-persistedstate';
import { createApp, nextTick, ref } from 'vue';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { persistedStoreKey } from './persisted-store-key';

beforeEach(() => localStorage.clear());
afterEach(() => vi.restoreAllMocks());

const createPersistedStore = (storeId = 'settings') => {
  const pinia = createPinia();
  createApp({}).use(pinia);
  pinia.use(createPersistedState({ key: persistedStoreKey }));
  setActivePinia(pinia);
  return defineStore(storeId, () => ({ token: ref('') }), { persist: true })();
};

test('persistedStoreKey keeps an existing legacy key so saved data still hydrates', () => {
  localStorage.setItem('settings', '{}');
  expect(persistedStoreKey('settings')).toBe('settings');
});

test('persistedStoreKey never adopts a foreign key that merely matches a new store id', () => {
  localStorage.setItem('calendar', '{"token":"foreign"}');
  expect(persistedStoreKey('calendar')).toBe('orgnote.store.calendar');
});

test('a new store never hydrates or overwrites a foreign key with the same id', async () => {
  localStorage.setItem('calendar', '{"token":"foreign"}');
  const store = createPersistedStore('calendar');
  expect(store.token).toBe('');
  store.token = 'ours';
  await nextTick();
  expect(localStorage.getItem('calendar')).toBe('{"token":"foreign"}');
  expect(JSON.parse(localStorage.getItem('orgnote.store.calendar') ?? '{}')).toEqual({ token: 'ours' });
});

test('persistedStoreKey uses the owned namespace for new installs and once it exists', () => {
  expect(persistedStoreKey('settings')).toBe('orgnote.store.settings');
  localStorage.setItem('settings', '{}');
  localStorage.setItem('orgnote.store.settings', '{}');
  expect(persistedStoreKey('settings')).toBe('orgnote.store.settings');
});

test('persistedStoreKey never writes and falls back to the owned key when storage cannot be read', () => {
  const setItem = vi.spyOn(localStorage, 'setItem');
  vi.spyOn(localStorage, 'getItem').mockImplementation(() => {
    throw new Error('SecurityError');
  });
  expect(persistedStoreKey('settings')).toBe('orgnote.store.settings');
  expect(setItem).not.toHaveBeenCalled();
});

test('a persisted store hydrates its legacy key even when storage is full', () => {
  localStorage.setItem('settings', '{"token":"saved"}');
  const setItem = vi.spyOn(localStorage, 'setItem').mockImplementation(() => {
    throw new DOMException('full', 'QuotaExceededError');
  });

  const store = createPersistedStore();

  expect(store.token).toBe('saved');
  expect(setItem).not.toHaveBeenCalled();
});

test('a persisted store on a new install saves under the owned namespace', async () => {
  const store = createPersistedStore();
  store.token = 'new';
  await nextTick();
  expect(JSON.parse(localStorage.getItem('orgnote.store.settings') ?? '{}')).toEqual({ token: 'new' });
  expect(localStorage.getItem('settings')).toBeNull();
});
