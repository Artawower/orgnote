import type { CompletionConfig, MultipleCompletionConfig } from 'orgnote-api';
import { shallowReactive } from 'vue';

export const createMultipleCompletion = <T>(config: MultipleCompletionConfig<T>) => {
  const { initialSelection = [], getKey, itemsGetter, onChange, ...options } = config;
  const selected = shallowReactive(new Map(initialSelection.map((item) => [getKey(item), item])));
  const values = () => [...selected.values()];
  const multiple = {
    get count() {
      return selected.size;
    },
    isChecked: (item: T) => selected.has(getKey(item)),
  };
  const toggle = (item: T) => {
    const key = getKey(item);
    if (!selected.delete(key)) selected.set(key, item);
    onChange?.(values());
  };
  const choice: CompletionConfig<T> = {
    ...options,
    type: 'choice',
    itemsGetter: async (...args) => {
      const { result, total } = await itemsGetter(...args);
      return { total, result: result.map((item) => ({ ...item, commandHandler: toggle })) };
    },
  };
  return { choice, selection: { multiple, values } };
};
