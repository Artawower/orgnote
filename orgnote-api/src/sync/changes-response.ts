import { safeParse } from 'valibot';
import { conflictRefs, type ConflictRef } from './conflict-wire';
import type { SyncChangesResponse } from '../remote-api';
import type { RemoteFile, SyncPosition } from './types';
import { getHttpHeader, isRecord } from './utils/http-headers';
import {
  InvalidSyncResponseError,
  type InvalidSyncResponseDetails,
} from './invalid-response-error';

const SYNC_CHANGES_OPERATION = 'syncChangesGet';

type ServerFields = Pick<SyncChangesResponse, 'serverTime' | 'cursor'>;

export interface FetchResult extends ServerFields, SyncPosition {
  reviewRequired?: boolean;
  conflicts?: ConflictRef[];
  files: RemoteFile[];
}

const reason = {
  missingData: 'missing_data',
  missingChanges: 'missing_changes',
  invalidServerTime: 'invalid_server_time',
  invalidHasMore: 'invalid_has_more',
  invalidCheckpoint: 'invalid_checkpoint',
  missingCursor: 'missing_cursor',
  invalidChange: 'invalid_change',
  invalidResponseShape: 'invalid_response_shape',
} as const;

export type InvalidSyncChangesResponseReason =
  (typeof reason)[keyof typeof reason];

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

export const validToken = (value: unknown): value is string =>
  typeof value === 'string' && /^[!-~]+$/.test(value);

export const parseChangesResponse = (response: unknown): FetchResult => {
  const page = parsePage(isRecord(response) ? response.data : undefined);
  if (typeof page !== 'string') return page;
  throw new InvalidSyncChangesResponseError(
    createInvalidResponseDetails(response, page)
  );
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
  reviewRequired,
}: Record<string, unknown>): SyncPosition | undefined => {
  if (reviewRequired !== undefined && typeof reviewRequired !== 'boolean')
    return undefined;
  if (checkpoint === undefined && generation === undefined) return {};
  if (validToken(checkpoint) && validToken(generation))
    return { checkpoint, generation };
  return undefined;
};

const parseReview = (data: Record<string, unknown>, position: SyncPosition) => {
  const review = data.reviewRequired ? { reviewRequired: true } : {};
  if (data.conflicts === undefined) return review;
  const refs = safeParse(conflictRefs, data.conflicts);
  if (!position.generation || !refs.success) return;
  if (new Set(refs.output.map((ref) => ref.id)).size !== refs.output.length)
    return;
  return { ...review, conflicts: refs.output };
};

const parsePage = (
  body: unknown
): FetchResult | InvalidSyncChangesResponseReason => {
  const data = getDataField(body);
  if (!data) return reason.missingData;
  const { changes, serverTime, hasMore, cursor } = data;
  if (!Array.isArray(changes)) return reason.missingChanges;
  if (!changes.every(validChange)) return reason.invalidChange;
  if (
    typeof serverTime !== 'string' ||
    !Number.isFinite(Date.parse(serverTime))
  )
    return reason.invalidServerTime;
  if (typeof hasMore !== 'boolean') return reason.invalidHasMore;
  const position = parsePosition(data);
  if (!position) return reason.invalidCheckpoint;
  const review = parseReview(data, position);
  if (!review) return reason.invalidChange;
  const files = changes.map(toRemoteFile);
  if (!hasMore) return { files, serverTime, ...position, ...review };
  if (!validToken(cursor) || cursor === position.checkpoint)
    return reason.missingCursor;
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

export const getResponseStatus = (response: unknown): number | undefined => {
  if (!isRecord(response)) return undefined;
  return typeof response.status === 'number' ? response.status : undefined;
};

const getContentType = (response: unknown): string | undefined => {
  if (!isRecord(response)) return undefined;
  return getHttpHeader(response.headers, 'content-type');
};
