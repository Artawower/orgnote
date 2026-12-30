import {
  ErrorFileAlreadyExists,
  I18N,
  isOrgFile,
  type CreateNoteOptions,
  type DiskFile,
  type FileSystem,
  type OrgNoteApi,
} from 'orgnote-api';
import { textToUint8Array, to } from 'orgnote-api/utils';
import { FileSystemChangedError } from 'src/infrastructure/file-systems/file-system-changed-error';
import { buildNoteContent } from 'src/utils/create-note-from-link';
import { createDirPath } from 'src/utils/create-dir-path';
import { createDirItemsGetter } from 'src/utils/dir-items-getter';
import { normalizeOrgFilePath } from 'src/utils/normalize-org-file-path';

const validateNewOrgFilePath = async (
  api: OrgNoteApi,
  value: string,
): Promise<{ valid: true } | { valid: false; message: string }> => {
  const filePath = normalizeOrgFilePath(value.trim());
  if (!filePath || filePath.endsWith('/')) return { valid: false, message: 'File name is required' };

  const existing = await api.core.useFileSystem().fileInfo(filePath);
  if (existing) return { valid: false, message: 'File already exists' };

  return { valid: true };
};

export const pickNewOrgFilePath = async (api: OrgNoteApi): Promise<string> => {
  const fm = api.core.useFileManager();
  const filePath = await getNewFileName(api, fm.focusDirPath);
  return normalizeOrgFilePath(filePath);
};

const renderNoteContent = async (path: string, options: CreateNoteOptions): Promise<string> => {
  if (options.renderContent) return await options.renderContent(path, options.title);
  if (!options.title || !isOrgFile(path)) return '';
  return buildNoteContent(crypto.randomUUID(), options.title);
};

interface StorageTarget {
  readonly fs?: FileSystem;
  readonly sessionId?: number;
}

const captureStorageTarget = (api: OrgNoteApi): StorageTarget => {
  const manager = api.core.useFileSystemManager();
  return { fs: manager.currentFs, sessionId: manager.currentSession?.id };
};

const assertSameStorage = (api: OrgNoteApi, target: StorageTarget, path: string): void => {
  const current = captureStorageTarget(api);
  const isSame = current.fs === target.fs && current.sessionId === target.sessionId;
  if (!isSame) throw new FileSystemChangedError(path);
};

export const createNoteFile = async (
  api: OrgNoteApi,
  options: CreateNoteOptions = {},
): Promise<string> => {
  const target = captureStorageTarget(api);
  const filePath = options.path ?? (await pickNewOrgFilePath(api));

  if (!filePath) {
    return '';
  }

  const content = await renderNoteContent(filePath, options);
  assertSameStorage(api, target, filePath);
  const created = await to(api.core.useFileContent().create)(filePath, textToUint8Array(content), {
    sessionId: target.sessionId,
  });
  if (created.isOk()) return filePath;
  const isPromptedCollision = !options.path && created.error instanceof ErrorFileAlreadyExists;
  if (isPromptedCollision) return '';
  throw created.error;
};

const getNewFileName = async (api: OrgNoteApi, filePath: string): Promise<string> => {
  const completion = api.core.useCompletion();

  return await completion.open<DiskFile, string>({
    type: 'input-choice',
    searchText: createDirPath(filePath),
    placeholder: I18N.FILE_NAME,
    validateInput: (value) => validateNewOrgFilePath(api, value),
    itemsGetter: createDirItemsGetter(api),
  });
};
