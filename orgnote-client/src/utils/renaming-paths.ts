import { toAbsolutePath } from 'orgnote-api';

const renamingPaths = new Map<string, number>();

export const markRenaming = (path: string): void => {
  const key = toAbsolutePath(path);
  renamingPaths.set(key, (renamingPaths.get(key) ?? 0) + 1);
};

export const unmarkRenaming = (path: string): void => {
  const key = toAbsolutePath(path);
  const count = (renamingPaths.get(key) ?? 0) - 1;
  if (count > 0) renamingPaths.set(key, count);
  else renamingPaths.delete(key);
};

export const isRenaming = (path: string): boolean => renamingPaths.has(toAbsolutePath(path));
