import { isArmoredPgp } from '../../utils/is-gpg-encrypted';
import { to } from '../../utils/to-error';
import {
  isMergeableFile,
  MergeOutcome,
  type MergeInputs,
  type MergeResult,
} from '../types';
import { isOrgNoteConfigPath } from '../config-path';
import { mergeText } from './text-merge';
import { mergeToml } from './toml-merge';

const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
const decode = to((bytes: Uint8Array) => decoder.decode(bytes));

export const canMerge = (path: string, bytes: Uint8Array): boolean => {
  if (!isMergeableFile(path, bytes.length) || bytes.includes(0)) return false;
  const text = decode(bytes);
  if (text.isErr() || text.value.startsWith('\uFEFF')) return false;
  return !text.value.split('\n').some((line) => isArmoredPgp(line.trimStart()));
};

export const mergeFile = (path: string, inputs: MergeInputs): MergeResult => {
  if (!Object.values(inputs).every((bytes) => canMerge(path, bytes)))
    return { outcome: MergeOutcome.Ambiguous };
  return isOrgNoteConfigPath(path) ? mergeToml(inputs) : mergeText(inputs);
};
