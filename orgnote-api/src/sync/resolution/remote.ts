import { HttpStatusCode, type AxiosInstance } from 'axios';
import * as v from 'valibot';
import { validateSyncFileResponse } from '../download-response';
import { SyncReplanError } from '../guard';
import { syncGenerationHeaders } from '../position';
import { getHttpHeader } from '../utils/http-headers';
import { assertCurrent } from '../operations/local';
import type { SyncContext } from '../types';
import type { ConflictStore } from '../conflict-store';
import type { ConflictReview } from './review';

export interface ReviewContext extends SyncContext {
  api: AxiosInstance;
  conflicts: ConflictStore;
  ignorePatterns?: string[];
  persist?: () => void;
}
const positive = v.pipe(v.number(), v.safeInteger(), v.minValue(1));
const receipt = v.object({
  path: v.string(),
  expected: v.pipe(v.number(), v.safeInteger(), v.minValue(0)),
  version: v.pipe(v.number(), v.safeInteger(), v.minValue(0)),
  hash: v.union([v.literal(''), v.pipe(v.string(), v.regex(/^[a-f0-9]{64}$/))]),
});
const tombstone = v.object({
  data: v.object({ deleted: v.literal(true), version: positive }),
});
const endpoint = '/sync/conflicts';

export const readHead = async (ctx: ReviewContext, path: string) => {
  assertCurrent(ctx);
  const res = await ctx.api.get<ArrayBuffer>('/sync/files', {
    params: { path },
    responseType: 'arraybuffer',
    validateStatus: (s) => s === 200 || s === 404,
  });
  if (res.status === HttpStatusCode.NotFound) {
    const data = JSON.parse(new TextDecoder().decode(res.data));
    const missing = v.object({
      message: v.literal('file not found'),
      data: v.null(),
    });
    if (v.is(missing, data)) return { version: 0, remote: undefined };
    const parsed = v.parse(tombstone, data);
    return { version: parsed.data.version, remote: undefined };
  }
  const version = v.parse(
    positive,
    Number(getHttpHeader(res.headers, 'x-file-version'))
  );
  const remote = await validateSyncFileResponse(res, { path, version });
  return { version, remote };
};

export const readDecision = async (
  ctx: Pick<ReviewContext, 'api' | 'isCurrent'>,
  ref: { id: string; generation?: string; path: string }
) => {
  if (!ref.generation) return false;
  if (ctx.isCurrent && !ctx.isCurrent()) throw new SyncReplanError();
  const res = await ctx.api.get(`${endpoint}/decision`, {
    params: { id: ref.id },
    headers: syncGenerationHeaders(ref.generation),
  });
  if (res.status === HttpStatusCode.NoContent) return false;
  if (
    res.status !== HttpStatusCode.Ok ||
    v.parse(receipt, res.data).path !== ref.path
  )
    throw new SyncReplanError();
  return true;
};

export const publishResolution = async (
  ctx: ReviewContext,
  review: ConflictReview,
  file?: { content: Uint8Array; contentHash: string }
) => {
  const { id, path, generation, version } = review;
  if (!generation || review.decided) throw new SyncReplanError();
  const hash = file?.contentHash ?? '';
  const body = file ? new Uint8Array(file.content).buffer : new ArrayBuffer(0);
  const result = await ctx.api.post(`${endpoint}/resolve`, body, {
    params: { id, path, version, outcome: hash || 'deleted' },
    headers: {
      ...syncGenerationHeaders(generation),
      'Content-Type': 'application/octet-stream',
    },
    transformRequest: [
      (data: ArrayBuffer) => {
        assertCurrent(ctx);
        return data;
      },
    ],
    validateStatus: (status) => status === 200 || status === 409,
  });
  if (result.status !== HttpStatusCode.Ok) throw new SyncReplanError();
  const ack = v.parse(receipt, result.data);
  if (
    ack.path !== path ||
    ack.expected !== version ||
    ack.hash !== hash ||
    ack.version !== version + Number(hash !== review.remoteHash)
  )
    throw new SyncReplanError();
  return ack.version;
};
