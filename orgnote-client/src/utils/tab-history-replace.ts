import { toRaw } from 'vue';
import type { Router } from 'vue-router';

const expectedReplaces = new WeakMap<Router, string>();

export const withHistoryReplace = async <T>(
  router: Router,
  fullPath: string,
  replace: () => Promise<T>,
): Promise<T> => {
  const key = toRaw(router);
  expectedReplaces.set(key, fullPath);
  try {
    return await replace();
  } finally {
    if (expectedReplaces.get(key) === fullPath) expectedReplaces.delete(key);
  }
};

export const isHistoryReplace = (router: Router, fullPath: string): boolean =>
  expectedReplaces.get(toRaw(router)) === fullPath;
