import { SyncProtocolError } from './protocol-error';
import { HttpStatusCode } from 'axios';
import { to } from '../utils/to-error';
import type { SyncApi, SyncPosition } from './types';
import { isRecord } from './utils/http-headers';
import { SyncReviewRequiredError } from './review-required-error';
import {
  type FetchResult,
  getResponseStatus,
  parseChangesResponse,
  validToken,
} from './changes-response';

const DEFAULT_LIMIT = 100;

type ChangesApi = Pick<SyncApi, 'syncChangesGet'>;
type PageRequest = (
  cursor?: string
) => ReturnType<ChangesApi['syncChangesGet']>;

interface FeedOptions extends SyncPosition {
  legacySince?: string;
  full?: boolean;
}

const validSavedPosition = ({
  generation,
  checkpoint,
}: SyncPosition): boolean => {
  if (generation === undefined) return checkpoint === undefined;
  return (
    validToken(generation) &&
    (checkpoint === undefined || validToken(checkpoint))
  );
};

const feedHeaders = (options: FeedOptions) => {
  if (!validSavedPosition(options))
    throw new SyncReviewRequiredError('position');
  const { checkpoint, full } = options;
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
  const generationChanged = legacy
    ? first.generation !== undefined
    : options.generation !== undefined &&
      options.generation !== first.generation;
  if (generationChanged) throw new SyncReviewRequiredError('position');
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
    if (seen.has(cursor)) throw new SyncProtocolError('repeatedCursor');
    seen.add(cursor);
    const page = await fetchPage(request, cursor);
    if (
      page.checkpoint !== first.checkpoint ||
      page.generation !== first.generation ||
      page.reviewRequired !== first.reviewRequired
    )
      throw new SyncReviewRequiredError('position');
    result.files.push(...page.files);
    cursor = page.cursor;
  }
  return result;
};

const fetchPage = async (
  request: PageRequest,
  cursor?: string
): Promise<FetchResult> => {
  const result = await to(request, (error) => error)(cursor);
  if (result.isErr()) {
    if (isRecord(result.error)) checkFeedStatus(result.error.response);
    throw result.error;
  }
  checkFeedStatus(result.value);
  return parseChangesResponse(result.value);
};

const checkFeedStatus = (response: unknown): void => {
  if (getResponseStatus(response) === HttpStatusCode.Conflict)
    throw new SyncReviewRequiredError('position');
};
