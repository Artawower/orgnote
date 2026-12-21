import { expect, test } from 'vitest';
import { textToUint8Array } from '../../../utils/binary';
import { mergeText } from '../text-merge';
import { MergeOutcome } from '../../types';

const enc = (s: string) => textToUint8Array(s);

test('returns remote when base is empty and local is empty', () => {
  const result = mergeText({
    base: new Uint8Array(0),
    local: new Uint8Array(0),
    remote: enc('remote text'),
  });

  expect(result.outcome).toBe(MergeOutcome.Merged);
  expect(new TextDecoder().decode(result.mergedContent!)).toBe('remote text');
});

test('returns local when base is empty and remote is empty', () => {
  const result = mergeText({
    base: new Uint8Array(0),
    local: enc('local text'),
    remote: new Uint8Array(0),
  });

  expect(result.outcome).toBe(MergeOutcome.Merged);
  expect(new TextDecoder().decode(result.mergedContent!)).toBe('local text');
});

test('returns remote when local equals base', () => {
  const base = enc('* TODO Task one\n');
  const result = mergeText({
    base,
    local: base,
    remote: enc('* DONE Task one\n'),
  });

  expect(result.outcome).toBe(MergeOutcome.Merged);
  expect(new TextDecoder().decode(result.mergedContent!)).toBe(
    '* DONE Task one\n'
  );
});

test('returns local when remote equals base', () => {
  const base = enc('* TODO Task one\n');
  const result = mergeText({
    base,
    local: enc('* TODO Task one\n** Subtask\n'),
    remote: base,
  });

  expect(result.outcome).toBe(MergeOutcome.Merged);
  expect(new TextDecoder().decode(result.mergedContent!)).toBe(
    '* TODO Task one\n** Subtask\n'
  );
});

test('returns local when all three are identical', () => {
  const content = enc('* Same content\n');
  const result = mergeText({ base: content, local: content, remote: content });

  expect(result.outcome).toBe(MergeOutcome.Merged);
  expect(new TextDecoder().decode(result.mergedContent!)).toBe(
    '* Same content\n'
  );
});

test('merges non-overlapping edits from local and remote', () => {
  const base = enc('* TODO Task one\n* TODO Task two\n');
  const local = enc('* DONE Task one\n* TODO Task two\n');
  const remote = enc('* TODO Task one\n* DONE Task two\n');

  const result = mergeText({ base, local, remote });

  expect(result.outcome).toBe(MergeOutcome.Merged);
  const merged = new TextDecoder().decode(result.mergedContent!);
  expect(merged).toContain('DONE Task one');
  expect(merged).toContain('DONE Task two');
});

test('diff-match-patch returns ambiguous for overlapping changes on same region', () => {
  const base = enc('* TODO Task one\n');
  const local = enc('* DONE Task one\n');
  const remote = enc('* CANCELLED Task one\n');

  const result = mergeText({ base, local, remote });

  expect(result.outcome).toBe(MergeOutcome.Ambiguous);
  expect(result.mergedContent).toBeUndefined();
});

const expectAmbiguousInBothOrders = (
  original: string,
  a: string,
  b: string
) => {
  const base = enc(original);
  const local = enc(a);
  const remote = enc(b);
  const ambiguous = { outcome: MergeOutcome.Ambiguous };

  expect(mergeText({ base, local, remote })).toEqual(ambiguous);
  expect(mergeText({ base, local: remote, remote: local })).toEqual(ambiguous);
};

test('mergeText rejects competing appends', () => {
  expectAmbiguousInBothOrders('* A\n', '* A\n* B\n', '* A\n* C\n');
});

test('mergeText rejects an insertion at the start of a replacement', () => {
  expectAmbiguousInBothOrders('X', 'a', 'bX');
});

test('mergeText rejects an insertion at the end of a replacement', () => {
  expectAmbiguousInBothOrders('X', 'a', 'Xb');
});

test('mergeText rejects an insertion at a deletion boundary', () => {
  expectAmbiguousInBothOrders('XY', 'Y', 'XbY');
});

test('mergeText keeps identical insertions once', () => {
  const result = mergeText({
    base: enc('X'),
    local: enc('Xb'),
    remote: enc('Xb'),
  });

  expect(result).toEqual({
    outcome: MergeOutcome.Merged,
    mergedContent: enc('Xb'),
  });
});

test('mergeText merges insertions at different positions', () => {
  const result = mergeText({
    base: enc('X'),
    local: enc('aX'),
    remote: enc('Xb'),
  });

  expect(result).toEqual({
    outcome: MergeOutcome.Merged,
    mergedContent: enc('aXb'),
  });
});

test('mergeText merges adjacent replacements', () => {
  const result = mergeText({
    base: enc('XY'),
    local: enc('aY'),
    remote: enc('Xb'),
  });

  expect(result).toEqual({
    outcome: MergeOutcome.Merged,
    mergedContent: enc('ab'),
  });
});

test('handles empty string content', () => {
  const result = mergeText({
    base: enc(''),
    local: enc(''),
    remote: enc(''),
  });

  expect(result.outcome).toBe(MergeOutcome.Merged);
});
