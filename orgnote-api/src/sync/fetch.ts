import type { SyncChangesResponse } from '../remote-api';
import type { SyncApi, RemoteFile } from './types';
import { getHttpHeader, isRecord } from './utils/http-headers';
import {
  InvalidSyncResponseError,
  type InvalidSyncResponseDetails,
} from './invalid-response-error';

const DEFAULT_LIMIT = 100;
const SYNC_CHANGES_OPERATION = 'syncChangesGet';

type ServerFields = Pick<SyncChangesResponse, 'serverTime' | 'cursor'>;

export interface FetchResult extends ServerFields {
  files: RemoteFile[];
}

export type InvalidSyncChangesResponseReason =
  | 'missing_data'
  | 'missing_changes'
  | 'invalid_server_time'
  | 'invalid_has_more'
  | 'missing_cursor'
  | 'invalid_change'
  | 'invalid_response_shape';

export interface InvalidSyncChangesResponseDetails
  extends InvalidSyncResponseDetails {
  operation: typeof SYNC_CHANGES_OPERATION;
  reason: InvalidSyncChangesResponseReason;
  topLevelKeys: string[];
  dataKeys: string[];
}

export class InvalidSyncChangesResponseError extends InvalidSyncResponseError<InvalidSyncChangesResponseDetails> {
  constructor(details: InvalidSyncChangesResponseDetails) {
    super(
      'Invalid sync changes response. Check the configured API URL.',
      'InvalidSyncChangesResponseError',
      details
    );
  }
}

export const fetchRemoteChanges = async (
  api: Pick<SyncApi, 'syncChangesGet'>,
  since?: string
): Promise<FetchResult> => {
  const seen = new Set<string>();
  let page = await fetchPage(api, since);
  const { serverTime } = page;
  const files = page.files;
  while (page.cursor) {
    if (seen.has(page.cursor)) throw new Error('Change feed cursor repeated');
    seen.add(page.cursor);
    page = await fetchPage(api, since, page.cursor);
    files.push(...page.files);
  }
  return { files, serverTime };
};

const toTimestamp = (isoString?: string): number | undefined => {
  if (!isoString) return undefined;
  return new Date(isoString).getTime();
};

const fetchPage = async (
  api: Pick<SyncApi, 'syncChangesGet'>,
  since?: string,
  cursor?: string
): Promise<FetchResult> => {
  const sinceMs = toTimestamp(since);
  const response = await api.syncChangesGet(sinceMs, DEFAULT_LIMIT, cursor);
  const page = parsePage(response.data);
  if (typeof page === 'string') {
    throw new InvalidSyncChangesResponseError(
      createInvalidResponseDetails(response, page)
    );
  }
  return page;
};

const getDataField = (body: unknown): Record<string, unknown> | undefined =>
  isRecord(body) && isRecord(body.data) ? body.data : undefined;

const getKeys = (value: unknown): string[] =>
  isRecord(value) ? Object.keys(value) : [];

const validChange = (value: unknown): value is RemoteFile =>
  isRecord(value) &&
  typeof value.path === 'string' &&
  value.path.startsWith('/') &&
  typeof value.updatedAt === 'string' &&
  typeof value.deleted === 'boolean' &&
  typeof value.version === 'number' &&
  Number.isSafeInteger(value.version) &&
  value.version > 0 &&
  (value.contentHash === undefined || typeof value.contentHash === 'string');

const parsePage = (
  body: unknown
): FetchResult | InvalidSyncChangesResponseReason => {
  const data = getDataField(body);
  if (!data) return 'missing_data';
  const { changes, serverTime, hasMore, cursor } = data;
  if (!Array.isArray(changes)) return 'missing_changes';
  if (!changes.every(validChange)) return 'invalid_change';
  if (
    typeof serverTime !== 'string' ||
    !Number.isFinite(Date.parse(serverTime))
  )
    return 'invalid_server_time';
  if (typeof hasMore !== 'boolean') return 'invalid_has_more';
  const files = changes.map(
    ({ path, version, deleted, updatedAt, contentHash }) => ({
      path,
      version,
      deleted,
      updatedAt,
      contentHash,
    })
  );
  if (!hasMore) return { files, serverTime };
  if (typeof cursor !== 'string' || !cursor) return 'missing_cursor';
  return { files, serverTime, cursor };
};

const getResponseKind = (body: unknown): string => {
  if (typeof body === 'string') {
    return body.trimStart().startsWith('<') ? 'html' : 'text';
  }
  if (Array.isArray(body)) return 'array';
  if (isRecord(body)) return 'json-object';
  return typeof body;
};

const createInvalidResponseDetails = (
  response: unknown,
  reason: InvalidSyncChangesResponseReason
): InvalidSyncChangesResponseDetails => {
  const body = isRecord(response) ? response.data : undefined;
  return {
    operation: SYNC_CHANGES_OPERATION,
    reason,
    responseKind: getResponseKind(body),
    status: getResponseStatus(response),
    contentType: getContentType(response),
    topLevelKeys: getKeys(body),
    dataKeys: getKeys(getDataField(body)),
  };
};

const getResponseStatus = (response: unknown): number | undefined => {
  if (!isRecord(response)) return undefined;
  return typeof response.status === 'number' ? response.status : undefined;
};

const getContentType = (response: unknown): string | undefined => {
  if (!isRecord(response)) return undefined;
  return getHttpHeader(response.headers, 'content-type');
};
