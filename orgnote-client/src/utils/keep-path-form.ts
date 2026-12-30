import { toRelativePath } from 'orgnote-api';

export const keepPathForm = (template: string, path: string): string =>
  template.startsWith('/') ? path : toRelativePath(path);
