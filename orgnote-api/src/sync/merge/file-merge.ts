import { isArmoredPgp } from '../../utils/is-gpg-encrypted';
import { to } from '../../utils/to-error';
import {
  isMergeableFile,
  MAX_MERGEABLE_SIZE_BYTES,
  MergeOutcome,
  type MergeInputs,
  type MergeResult,
} from '../types';
import { isOrgNoteConfigPath } from '../config-path';
import { hasConflictMarkers } from './conflict-markers';
import { mergeOrg } from './org-merge';
import { mergeText } from './text-merge';
import { mergeToml } from './toml-merge';

const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
const decode = to((bytes: Uint8Array) => decoder.decode(bytes));

const isPlainText = (bytes: Uint8Array): boolean => {
  if (bytes.includes(0)) return false;
  const text = decode(bytes);
  if (text.isErr() || text.value.startsWith('\uFEFF')) return false;
  return !text.value.split('\n').some((line) => isArmoredPgp(line.trimStart()));
};

export const canReviewText = (bytes: Uint8Array): boolean =>
  bytes.length <= MAX_MERGEABLE_SIZE_BYTES && isPlainText(bytes);

export const canMerge = (path: string, bytes: Uint8Array): boolean =>
  isMergeableFile(path, bytes.length) && isPlainText(bytes);

const mergerFor = (path: string) => {
  if (isOrgNoteConfigPath(path)) return mergeToml;
  return path.endsWith('.org') ? mergeOrg : mergeText;
};

export const mergeFile = (path: string, inputs: MergeInputs): MergeResult => {
  if (
    Object.values(inputs).some(
      (bytes) => !canMerge(path, bytes) || hasConflictMarkers(path, bytes)
    )
  )
    return { outcome: MergeOutcome.Ambiguous };
  const result = mergerFor(path)(inputs);
  if (result.mergedContent && hasConflictMarkers(path, result.mergedContent))
    return { outcome: MergeOutcome.Ambiguous };
  return result;
};
