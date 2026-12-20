import DiffMatchPatch, { type Diff } from 'diff-match-patch';
import type { ChangeSpec } from '@codemirror/state';

const DIFF_EQUAL = 0;
const DIFF_DELETE = -1;
const LOW_SURROGATE_START = 0xdc00;
const LOW_SURROGATE_END = 0xdfff;
const diffEngine = new DiffMatchPatch();

interface Hunk {
  readonly from: number;
  removed: string;
  inserted: string;
}

const isLowSurrogateAt = (text: string, index: number): boolean => {
  const code = text.charCodeAt(index);
  return code >= LOW_SURROGATE_START && code <= LOW_SURROGATE_END;
};

const splitsPair = (a: string, aIndex: number, b: string, bIndex: number): boolean =>
  isLowSurrogateAt(a, aIndex) || isLowSurrogateAt(b, bIndex);

const commonPrefixLength = (a: string, b: string): number => {
  const max = Math.min(a.length, b.length);
  let length = 0;
  while (length < max && a[length] === b[length]) length += 1;
  if (length > 0 && splitsPair(a, length, b, length)) length -= 1;
  return length;
};

const commonSuffixLength = (a: string, b: string, prefix: number): number => {
  const max = Math.min(a.length, b.length) - prefix;
  let length = 0;
  while (length < max && a[a.length - 1 - length] === b[b.length - 1 - length]) length += 1;
  if (length > 0 && splitsPair(a, a.length - length, b, b.length - length)) length -= 1;
  return length;
};

const narrowHunk = ({ from, removed, inserted }: Hunk): ChangeSpec => {
  const prefix = commonPrefixLength(removed, inserted);
  const suffix = commonSuffixLength(removed, inserted, prefix);
  return {
    from: from + prefix,
    to: from + removed.length - suffix,
    insert: inserted.slice(prefix, inserted.length - suffix),
  };
};

const diffLines = (current: string, next: string): Diff[] => {
  const { chars1, chars2, lineArray } = diffEngine.diff_linesToChars_(current, next);
  const diffs = diffEngine.diff_main(chars1, chars2, false);
  diffEngine.diff_charsToLines_(diffs, lineArray);
  return diffs;
};

const collectHunks = (diffs: readonly Diff[]): Hunk[] => {
  const hunks: Hunk[] = [];
  let position = 0;
  let open: Hunk | undefined;
  diffs.forEach(([operation, text]) => {
    if (operation === DIFF_EQUAL) {
      open = undefined;
      position += text.length;
      return;
    }
    open ??= { from: position, removed: '', inserted: '' };
    if (hunks.at(-1) !== open) hunks.push(open);
    if (operation === DIFF_DELETE) {
      open.removed += text;
      position += text.length;
      return;
    }
    open.inserted += text;
  });
  return hunks;
};

export const documentChanges = (current: string, next: string): ChangeSpec[] =>
  collectHunks(diffLines(current, next)).map(narrowHunk);
