import { mount } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import { beforeEach, expect, test, vi } from 'vitest';
import type { OrgNoteApi } from 'orgnote-api';
import { useCompletionStore } from './completion';
import { useModalStore } from './modal';
import CompletionInput from 'src/containers/CompletionInput.vue';
import CompletionResultItem from 'src/containers/CompletionResultItem.vue';

vi.mock('./config', () => ({
  useConfigStore: () => ({ config: { completion: { defaultCompletionLimit: 20 } } }),
}));
vi.mock('src/containers/AppCompletion.vue', () => ({ default: { name: 'AppCompletion' } }));
vi.mock('src/boot/api', () => ({
  api: {
    core: { useCompletion: () => useCompletionStore() },
    ui: { useModal: () => useModalStore() },
  },
}));

beforeEach(() => {
  setActivePinia(createPinia());
});

const completion = (): ReturnType<OrgNoteApi['core']['useCompletion']> => useCompletionStore();

test('openMultiple keeps selections across new objects, filters and pages until dismissal', async () => {
  const store = completion();
  const onChange = vi.fn();
  const result = store.openMultiple<{ id: number }>({
    initialSelection: [{ id: 1 }],
    getKey: (item) => item.id,
    itemsGetter: async (query, _limit, offset) => ({
      total: 2,
      result: [{ title: query, data: { id: query ? 1 : (offset ?? 0) + 1 } }],
    }),
    onChange,
  });
  await store.search(1, 1);
  const active = store.activeCompletion!;
  const second = active.candidates![1]!;
  second.commandHandler(second.data);
  expect(onChange).toHaveBeenCalledWith([{ id: 1 }, { id: 2 }]);
  active.searchQuery = 'first';
  await store.search();
  expect(active.multiple?.isChecked(active.candidates![0]!.data)).toBe(true);
  active.candidates![0]!.commandHandler(active.candidates![0]!.data);
  expect(active.multiple?.count).toBe(1);
  useModalStore().close();
  expect(await result).toEqual([{ id: 2 }]);
  expect(store.activeCompletion).toBeUndefined();
});

test('openMultiple toggles with click and Enter and allows clearing every selection', async () => {
  const store = completion();
  const result = store.openMultiple<string>({
    getKey: (value) => value,
    itemsGetter: () => ({ result: [{ title: 'Inbox', data: 'inbox' }] }),
  });
  await store.search();
  const row = mount(CompletionResultItem, {
    props: { item: store.activeCompletion!.candidates![0]!, index: 0 },
    global: { stubs: { AppIcon: true, CompletionResultDefaultItem: true } },
  });
  const input = mount(CompletionInput, {
    global: { stubs: { SearchInput: { template: '<input />' } } },
  });
  const checkbox = row.get('[role="checkbox"]');
  expect(checkbox.attributes('aria-checked')).toBe('false');
  await checkbox.trigger('click');
  expect(checkbox.attributes('aria-checked')).toBe('true');
  await input.get('input').trigger('keypress', { key: 'Enter' });
  expect(checkbox.attributes('aria-checked')).toBe('false');
  await store.close();
  expect(await result).toEqual([]);
});
