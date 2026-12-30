import {
  fileNameKey,
  getNoteExtension,
  isOrgFile,
  join,
  titleToNoteFileName,
  toAbsolutePath,
} from 'orgnote-api';
import { getFileDirPath } from 'src/utils/get-file-dir-path';

export type TitleRenamePlan =
  | { readonly kind: 'skip' }
  | { readonly kind: 'case-only' }
  | { readonly kind: 'rename'; readonly target: string };

const SKIP: TitleRenamePlan = { kind: 'skip' };

const resolveTarget = (path: string, title: string): string | undefined => {
  if (!isOrgFile(path)) return;
  const fileName = titleToNoteFileName(title, getNoteExtension(path));
  return fileName ? join(getFileDirPath(path), fileName) : undefined;
};

export const planTitleRename = (filePath: string, title: string): TitleRenamePlan => {
  const path = toAbsolutePath(filePath);
  const target = resolveTarget(path, title);
  if (!target || target.normalize('NFC') === path.normalize('NFC')) return SKIP;
  if (fileNameKey(target) === fileNameKey(path)) return { kind: 'case-only' };
  return { kind: 'rename', target };
};
