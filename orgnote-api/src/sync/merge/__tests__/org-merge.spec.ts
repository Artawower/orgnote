import { expect, test } from 'vitest';
import { textToUint8Array as bytes } from '../../../utils/binary';
import { MergeOutcome } from '../../types';
import { mergeFile } from '../file-merge';

const heading = (id: string, body: string) =>
  `* TODO ${id}\n:PROPERTIES:\n:ID: ${id}\n:END:\n${body}\n`;
const a = heading('A', 'alpha');
const b = heading('B', 'beta');
const edited = heading('A', 'edited');
const base = a + b;
const moved = b + a;
const merge = (original: string, local: string, remote: string) =>
  mergeFile('/tasks.org', {
    base: bytes(original),
    local: bytes(local),
    remote: bytes(remote),
  });

test('mergeFile applies a body edit to its moved Org ID in either order', () => {
  const expected = {
    outcome: MergeOutcome.Merged,
    mergedContent: bytes(b + edited),
  };
  expect(merge(base, moved, edited + b)).toEqual(expected);
  expect(merge(base, edited + b, moved)).toEqual(expected);
});

test('mergeFile preserves the exact preamble, Unicode and CRLF around moved ranges', () => {
  const note = (text: string) =>
    '#+title: 🌲\r\n' + text.replaceAll('\n', '\r\n');
  const changed = heading('B', '😄  ');
  expect(
    merge(note(base), note(moved), note(a + changed)).mergedContent
  ).toEqual(bytes(note(changed + a)));
});

test.each([
  ['duplicate ID', base, moved, edited + b.replace(':ID: B', ':ID: A')],
  [
    'repeated property',
    base,
    moved,
    edited.replace(':END:', ':ID: A\n:END:') + b,
  ],
  ['nested owner', base, moved, edited + '*' + b],
  ['missing ID', base, moved, edited + b.replace(':ID: B', '')],
  [
    'competing moves',
    base + heading('C', 'c'),
    moved + heading('C', 'c'),
    heading('C', 'c') + base,
  ],
  [
    'competing TODO',
    base,
    moved.replace('TODO A', 'DONE A'),
    base.replace('TODO A', 'WAIT A'),
  ],
  ['missing final newline', base, moved, (a + b).trimEnd()],
  ['move with edit', base, b + edited, a + heading('B', 'changed')],
  ['preamble edit', base, moved, '#+title: changed\n' + base],
])('mergeFile leaves %s for manual review', (_, original, local, remote) => {
  expect(merge(original, local, remote)).toEqual({
    outcome: MergeOutcome.Ambiguous,
  });
  expect(merge(original, remote, local)).toEqual({
    outcome: MergeOutcome.Ambiguous,
  });
});

test('mergeFile never composes conflicting TODO keywords into a third state', () => {
  expect(merge('* TODO a\n', '* DONE a\n', '* TOGO a\n')).toEqual({
    outcome: MergeOutcome.Ambiguous,
  });
});

test('mergeFile leaves competing unidentified heading moves for review', () => {
  const one = '* A\nfoo\n';
  const two = '* B\nbar\n';
  const three = '* C\nbaz\n';
  expect(
    merge(one + two + three, two + one + three, three + one + two)
  ).toEqual({ outcome: MergeOutcome.Ambiguous });
});

test('mergeFile retains independent task edits without requiring IDs', () => {
  const original = '* TODO a\n* TODO b\n';
  expect(
    merge(
      original,
      original.replace('TODO a', 'DONE a'),
      original.replace('TODO b', 'DONE b')
    ).mergedContent
  ).toEqual(bytes('* DONE a\n* DONE b\n'));
});

test('mergeFile keeps an appended ID heading and an independent edit', () => {
  const added = heading('C', 'new');
  expect(merge(base, base + added, edited + b).mergedContent).toEqual(
    bytes(edited + b + added)
  );
  expect(merge(base, edited + b, base + added).mergedContent).toEqual(
    bytes(edited + b + added)
  );
});

test('mergeFile preserves an ID created on an existing heading alongside another edit', () => {
  const plain = '* TODO B\nbeta\n';
  expect(merge(a + plain, a + b, edited + plain).mergedContent).toEqual(
    bytes(edited + b)
  );
  expect(merge(a + plain, edited + plain, a + b).mergedContent).toEqual(
    bytes(edited + b)
  );
});

test('mergeFile never treats an ID reorder plus insertion as just an insertion', () => {
  const added = heading('C', 'new');
  expect(merge(base, moved + added, edited + b)).toEqual({
    outcome: MergeOutcome.Ambiguous,
  });
});

test('mergeFile keeps the file-level Org ID separate from heading identity', () => {
  const prefix = ':PROPERTIES:\n:ID: document\n:END:\n#+title: Daily\n';
  expect(
    merge(prefix + base, prefix + moved, prefix + edited + b).mergedContent
  ).toEqual(bytes(prefix + b + edited));
});

test('mergeFile avoids assigning a new ID to a moved unidentified heading', () => {
  const plain = '* B\nbeta\n';
  expect(merge(a + plain, a + b, plain + a)).toEqual({
    outcome: MergeOutcome.Ambiguous,
  });
});

test('mergeFile keeps a large reorder manual rather than parsing it on the UI thread', () => {
  const large = heading('A', 'a'.repeat(32768));
  expect(merge(large + b, b + large, edited + b)).toEqual({
    outcome: MergeOutcome.Ambiguous,
  });
});

test('mergeFile keeps a plain Org capture and an unrelated body edit in either order', () => {
  const original = '* Inbox\nfirst\n* Work\nsecond\n';
  const capture = '* New task\n';
  const changed = original.replace('first', 'updated');
  const expected = bytes(changed + capture);
  expect(merge(original, original + capture, changed).mergedContent).toEqual(expected);
  expect(merge(original, changed, original + capture).mergedContent).toEqual(expected);
});
