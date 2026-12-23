import type { SyncChangesResponse } from '../remote-api';
import { to } from '../utils/to-error';
import type { SyncApi, RemoteFile, SyncPosition } from './types';
import { getHttpHeader, isRecord } from './utils/http-headers';
import {
  InvalidSyncResponseError,
  type InvalidSyncResponseDetails,
} from './invalid-response-error';

const DEFAULT_LIMIT = 100;
const HTTP_CONFLICT = 409;
const SYNC_CHANGES_OPERATION = 'syncChangesGet';

const REVIEW_REQUIRED =
  'Sync checkpoint or generation changed. Review required.';

type ChangesApi = Pick<SyncApi, 'syncChangesGet'>;
type PageRequest = (
  cursor?: string
) => ReturnType<ChangesApi['syncChangesGet']>;

interface FeedOptions extends SyncPosition {
  legacySince?: string;
  full?: boolean;
}

type ServerFields = Pick<SyncChangesResponse, 'serverTime' | 'cursor'>;

export interface FetchResult extends ServerFields, SyncPosition {
  reviewRequired?: boolean;
  files: RemoteFile[];
}

export type InvalidSyncChangesResponseReason =
  | 'missing_data'
  | 'missing_changes'
  | 'invalid_server_time'
  | 'invalid_has_more'
  | 'invalid_checkpoint'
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

const validToken = (value: unknown): value is string =>
  typeof value === 'string' && /^[!-~]+$/.test(value);

const feedHeaders = ({ checkpoint, generation, full }: FeedOptions) => {
  if (generation !== undefined && !validToken(generation))
    throw new Error(REVIEW_REQUIRED);
  if (checkpoint !== undefined && (!validToken(checkpoint) || !generation))
    throw new Error(REVIEW_REQUIRED);
  return {
    'X-Sync-Protocol': '2',
    ...(!full && checkpoint && { 'X-Sync-Checkpoint': checkpoint }),
  };
};

export const fetchRemoteChanges = async (
  api: ChangesApi,
  options: FeedOptions | string = {}
): Promise<FetchResult> => {
  const legacy = typeof options === 'string';
  const headers = legacy ? undefined : feedHeaders(options);
  const request = (cursor?: string) =>
    legacy
      ? api.syncChangesGet(Date.parse(options), DEFAULT_LIMIT, cursor)
      : api.syncChangesGet(undefined, DEFAULT_LIMIT, cursor, { headers });
  const first = await fetchPage(request);
  if (legacy && first.generation) throw new Error(REVIEW_REQUIRED);
  if (!legacy && options.generation && options.generation !== first.generation)
    throw new Error(REVIEW_REQUIRED);
  // Only restart with a timestamp once the server has identified itself as legacy.
  if (!legacy && !first.generation && options.legacySince && !options.full)
    return fetchRemoteChanges(api, options.legacySince);
  return collectPages(first, request);
};

const collectPages = async (
  first: FetchResult,
  request: PageRequest
): Promise<FetchResult> => {
  const seen = new Set<string>();
  const { cursor: start, ...result } = first;
  let cursor = start;
  while (cursor) {
    if (seen.has(cursor)) throw new Error('Change feed cursor repeated');
    seen.add(cursor);
    const page = await fetchPage(request, cursor);
    if (
      page.checkpoint !== first.checkpoint ||
      page.generation !== first.generation ||
      page.reviewRequired !== first.reviewRequired
    )
      throw new Error(REVIEW_REQUIRED);
    result.files.push(...page.files);
    cursor = page.cursor;
  }
  return result;
};

const fetchPage = async (
  request: PageRequest,
  cursor?: string
): Promise<FetchResult> => {
  const result = await to(request, (error) => {
    if (isRecord(error) && getResponseStatus(error.response) === HTTP_CONFLICT)
      return new Error(REVIEW_REQUIRED);
    return error;
  })(cursor);
  if (result.isErr()) throw result.error;
  const response = result.value;
  if (response.status === HTTP_CONFLICT) throw new Error(REVIEW_REQUIRED);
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

export const validChange = (value: unknown): value is RemoteFile =>
  isRecord(value) &&
  typeof value.path === 'string' &&
  value.path.startsWith('/') &&
  typeof value.updatedAt === 'string' &&
  typeof value.deleted === 'boolean' &&
  typeof value.version === 'number' &&
  Number.isSafeInteger(value.version) &&
  value.version > 0 &&
  (value.contentHash === undefined || typeof value.contentHash === 'string');

const parsePosition = ({
  checkpoint,
  generation,
}: Record<string, unknown>): SyncPosition | undefined => {
  if (checkpoint === undefined && generation === undefined) return {};
  if (validToken(checkpoint) && validToken(generation))
    return { checkpoint, generation };
  return undefined;
};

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
  const position = parsePosition(data);
  if (!position) return 'invalid_checkpoint';
  if (
    data.reviewRequired !== undefined &&
    typeof data.reviewRequired !== 'boolean'
  )
    return 'invalid_checkpoint';
  const review = data.reviewRequired ? { reviewRequired: true } : {};
  const files = changes.map(toRemoteFile);
  if (!hasMore) return { files, serverTime, ...position, ...review };
  if (!validToken(cursor) || cursor === position.checkpoint)
    return 'missing_cursor';
  return { files, serverTime, ...position, ...review, cursor };
};

const toRemoteFile = ({
  path,
  version,
  deleted,
  updatedAt,
  contentHash,
}: RemoteFile): RemoteFile => ({
  path,
  version,
  deleted,
  updatedAt,
  contentHash,
});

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
