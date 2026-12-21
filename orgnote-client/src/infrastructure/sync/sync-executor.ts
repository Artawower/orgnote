import type {
  DeleteResult,
  UploadSnapshot,
  RemoteFile,
  SyncExecutor,
  UploadResult,
} from 'orgnote-api';
import { validateSyncFileResponse } from 'orgnote-api';
import type { VersionConflictResponse } from 'orgnote-api/remote-api';
import { sdk } from 'src/boot/axios';
import axios, { type AxiosError } from 'axios';
import { to } from 'orgnote-api/utils';

const fallbackFilename = 'file';

const isConflictError = (error: unknown): error is AxiosError<VersionConflictResponse> =>
  axios.isAxiosError(error) && error.response?.status === 409;

const extractConflictVersion = (error: AxiosError<VersionConflictResponse>): number =>
  error.response?.data?.serverVersion ?? 0;

const uploadFile = async (file: UploadSnapshot, expectedVersion: number): Promise<UploadResult> => {
  const { contentHash, content } = file;
  const blob = new File([new Uint8Array(content)], file.path.split('/').pop() ?? fallbackFilename);
  const result = await to(sdk.sync.syncFilesPut)(
    file.path,
    blob,
    contentHash,
    expectedVersion || undefined,
  );

  if (result.isOk()) {
    return { status: 'ok', version: result.value.data.data?.version ?? 0 };
  }

  if (isConflictError(result.error)) {
    return {
      status: 'conflict',
      serverVersion: extractConflictVersion(result.error),
      deleted: result.error.response?.data?.deleted,
    };
  }

  throw result.error;
};

const fetchFileContent = async (file: RemoteFile): Promise<Uint8Array> => {
  const response = await sdk.sync.syncFilesGet(file.path, { responseType: 'arraybuffer' });
  return validateSyncFileResponse(response, file);
};

const deleteRemoteFile = async (path: string, expectedVersion: number): Promise<DeleteResult> => {
  const result = await to(sdk.sync.syncFilesDelete)(path, expectedVersion);
  if (result.isOk()) return { status: 'ok', version: result.value.data.data?.version ?? 0 };
  if (isConflictError(result.error)) {
    return { status: 'conflict', serverVersion: extractConflictVersion(result.error) };
  }
  throw result.error;
};

export const createSyncExecutor = (): SyncExecutor => ({
  upload: uploadFile,
  fetchContent: fetchFileContent,
  deleteRemote: deleteRemoteFile,
});
