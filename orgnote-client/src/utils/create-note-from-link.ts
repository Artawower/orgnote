import { titleToNoteFileName } from 'orgnote-api';
import { UNTITLED_PAGE } from 'src/constants/untitled-page';
import { getFileDirPath } from './get-file-dir-path';

const UNTITLED_FILE_NAME = `${UNTITLED_PAGE}.org`;

export const buildNoteContent = (noteId: string, title: string): string =>
  `:PROPERTIES:\n:ID: ${noteId}\n:END:\n#+TITLE: ${title}\n`;

export const buildNoteFilePath = (title: string, currentFilePath: string): string => {
  const dir = getFileDirPath(currentFilePath);
  const fileName = titleToNoteFileName(title) ?? UNTITLED_FILE_NAME;
  if (dir === '/') return fileName;
  return `${dir}/${fileName}`;
};
