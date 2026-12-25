import type {
  DeleteResult,
  UploadSnapshot,
  RemoteFile,
  SyncExecutor,
  UploadResult,
} from 'orgnote-api';
import {
  revisionReader,
  resolveSyncWriteError,
  syncGenerationHeaders,
  validateSyncFileResponse,
} from 'orgnote-api';
import { api, sdk } from 'src/boot/axios';
import { to } from 'orgnote-api/utils';

const fallbackFilename = 'file';

const generationOptions = (generation?: string) =>
  generation ? { headers: syncGenerationHeaders(generation) } : undefined;

const uploadFile = async (
  file: UploadSnapshot,
  expectedVersion: number,
  generation?: string,
): Promise<UploadResult> => {
  const { contentHash, content } = file;
  const blob = new File([new Uint8Array(content)], file.path.split('/').pop() ?? fallbackFilename);
  const result = await to(sdk.sync.syncFilesPut)(
    file.path,
    blob,
    contentHash,
    expectedVersion || undefined,
    generationOptions(generation),
  );

  if (result.isOk()) {
    return { status: 'ok', version: result.value.data.data?.version ?? 0 };
  }

  return resolveSyncWriteError(result.error, 'upload');
};

const fetchFileContent = async (file: RemoteFile): Promise<Uint8Array> => {
  const response = await sdk.sync.syncFilesGet(file.path, { responseType: 'arraybuffer' });
  return validateSyncFileResponse(response, file);
};

const deleteRemoteFile = async (
  path: string,
  expectedVersion: number,
  generation?: string,
): Promise<DeleteResult> => {
  const result = await to(sdk.sync.syncFilesDelete)(
    path,
    expectedVersion,
    generationOptions(generation),
  );
  if (result.isOk()) return { status: 'ok', version: result.value.data.data?.version ?? 0 };
  return resolveSyncWriteError(result.error, 'delete');
};

export const createSyncExecutor = (generation?: string): SyncExecutor => ({
  upload: (file, version) => uploadFile(file, version, generation),
  fetchContent: fetchFileContent,
  fetchRevision: (query) => revisionReader(api)(query),
  deleteRemote: (path, version) => deleteRemoteFile(path, version, generation),
});
