import { SyncProtocolError, revisionReader, syncGenerationHeaders } from 'orgnote-api';
import { OrgNotePublishedConfig } from 'config.js';
import {
  SyncApiFactory,
  type HandlersHttpResponseFileUploadResponseAny,
  type HandlersHttpResponseModelsFileMetadataAny,
} from 'orgnote-api/remote-api';
import axios, { type AxiosInstance, type AxiosResponse } from 'axios';
import FormData from 'form-data';

type SyncApi = ReturnType<typeof SyncApiFactory> & {
  uploadFile: (
    filePath: string,
    formData: FormData,
    contentHash?: string,
    expectedVersion?: number,
    generation?: string
  ) => Promise<AxiosResponse<HandlersHttpResponseFileUploadResponseAny>>;
  fetchRevision: ReturnType<typeof revisionReader>;
  downloadFile: (path: string) => Promise<AxiosResponse<Buffer>>;
  deleteFile: (path: string, version: number, generation?: string) => Promise<AxiosResponse<HandlersHttpResponseModelsFileMetadataAny>>;
};

export type Api = {
  http: AxiosInstance;
  sync: SyncApi;
};

export function getApi(c: OrgNotePublishedConfig): Api {
  const axiosInstance = axios.create({
    baseURL: c.remoteAddress,
    timeout: +process.env.REQUEST_TIMEOUT || 15000,
    headers: {
      'X-Socket-ID': process.env.ORGNOTE_SOCKET_ID || undefined,
      Authorization: `Bearer ${c.token}`,
    },
  });

  const baseSync = SyncApiFactory(null, '', axiosInstance);

  const uploadFile = async (
    _filePath: string,
    formData: FormData,
    contentHash?: string,
    expectedVersion?: number,
    generation?: string
  ): Promise<AxiosResponse<HandlersHttpResponseFileUploadResponseAny>> => {
    if (expectedVersion !== undefined) {
      formData.append('expectedVersion', String(expectedVersion));
    }

    const headers = {
      ...formData.getHeaders(),
      ...syncGenerationHeaders(generation),
      ...(contentHash ? { 'x-content-hash': contentHash } : {}),
    };

    return axiosInstance.put('/sync/files', formData, {
      headers,
    });
  };

  const downloadFile = async (path: string): Promise<AxiosResponse<Buffer>> => {
    return axiosInstance.get('/sync/files', {
      params: { path },
      responseType: 'arraybuffer',
    });
  };

  const deleteFile = async (
    path: string,
    version: number,
    generation?: string
  ): Promise<AxiosResponse<HandlersHttpResponseModelsFileMetadataAny>> => {
    if (!Number.isSafeInteger(version) || version <= 0) {
      throw new SyncProtocolError('unversionedDelete');
    }
    return axiosInstance.delete('/sync/files', {
      params: { path, version },
      headers: syncGenerationHeaders(generation),
    });
  };

  return {
    http: axiosInstance,
    sync: {
      ...baseSync,
      uploadFile,
      downloadFile,
      fetchRevision: revisionReader(axiosInstance),
      deleteFile,
    },
  };
}
