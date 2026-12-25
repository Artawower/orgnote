import * as v from 'valibot';
import {
  ConflictStorageError,
  verifyConflict,
  type ConflictRecord,
} from './conflict-store';
import { quarantinePaths } from './scan';

const digest = v.pipe(v.string(), v.regex(/^[a-f0-9]{64}$/));
const version = v.pipe(v.number(), v.safeInteger(), v.minValue(1));
const side = v.union([
  v.object({ hash: digest }),
  v.picklist(['deleted', 'unknown']),
]);
const ref = {
  id: digest,
  path: v.pipe(
    v.string(),
    v.startsWith('/'),
    v.check((path) => {
      const blocked = new Set<string>();
      quarantinePaths([path], [], blocked);
      return !blocked.size && !path.startsWith('//');
    })
  ),
};
export const conflictRefs = v.array(v.object(ref));
export type ConflictRef = v.InferOutput<typeof conflictRefs>[number];
const header = v.object({
  ...ref,
  generation: v.string(),
  reason: v.picklist([
    'edit-edit',
    'edit-delete',
    'delete-edit',
    'unknown-lineage',
  ]),
  base: v.optional(
    v.object({
      version,
      hash: v.optional(digest),
      deleted: v.optional(v.boolean()),
    })
  ),
  remoteVersion: v.optional(version),
  local: side,
  remote: side,
  status: v.literal('open'),
  localSize: v.pipe(v.number(), v.safeInteger(), v.minValue(0)),
});
const maxHeader = 8192;
const newline = 10;

export const encodeConflict = (
  record: ConflictRecord
): Uint8Array<ArrayBuffer> => {
  const { local, remote, manifest } = record;
  const localSize = local?.byteLength ?? 0;
  const data = v.parse(header, { ...manifest, localSize });
  const prefix = new TextEncoder().encode(`${JSON.stringify(data)}\n`);
  if (prefix.length > maxHeader + 1) throw new ConflictStorageError();
  const bytes = new Uint8Array(
    prefix.length + localSize + (remote?.byteLength ?? 0)
  );
  bytes.set(prefix);
  if (local) bytes.set(local, prefix.length);
  if (remote) bytes.set(remote, prefix.length + localSize);
  return bytes;
};

export const decodeConflict = async (
  bytes: Uint8Array,
  expected: ConflictRef & { generation: string },
  binding: string
): Promise<ConflictRecord> => {
  const end = bytes.subarray(0, maxHeader + 1).indexOf(newline);
  if (end < 0) throw new ConflictStorageError();
  const text = new TextDecoder('utf-8', { fatal: true }).decode(
    bytes.subarray(0, end)
  );
  const { localSize, ...data } = v.parse(header, JSON.parse(text));
  const split = end + 1 + localSize;
  if (
    data.path !== expected.path ||
    data.generation !== expected.generation ||
    split > bytes.length
  )
    throw new ConflictStorageError();
  const local =
    typeof data.local === 'object' ? bytes.slice(end + 1, split) : undefined;
  const remote =
    typeof data.remote === 'object' ? bytes.slice(split) : undefined;
  if (
    (!local && !remote) ||
    (!local && localSize) ||
    (!remote && split !== bytes.length)
  )
    throw new ConflictStorageError();
  return verifyConflict(
    { manifest: { ...data, binding, replica: true }, local, remote },
    binding,
    expected.id
  );
};
