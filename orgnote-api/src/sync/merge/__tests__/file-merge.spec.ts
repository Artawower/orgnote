import { expect, test } from 'vitest';
import { textToUint8Array as bytes } from '../../../utils/binary';
import { MergeOutcome } from '../../types';
import { canMerge, canReviewText, mergeFile } from '../file-merge';

const base = bytes('old');
const inputs = { base, local: base, remote: bytes('new') };

test.each(['base', 'local', 'remote'])(
  'mergeFile rejects unsafe %s before short circuits',
  (side) => {
    const unsafe = [
      new Uint8Array([255]),
      bytes('a\0b'),
      bytes('<<<<<<< HEAD\na\n=======\nb\n>>>>>>> branch'),
      bytes('\uFEFFtext'),
      bytes('* Secret\n  -----BEGIN PGP MESSAGE-----'),
      new Uint8Array(524289).fill(65),
    ];
    for (const data of unsafe) {
      expect(mergeFile('/test.org', { ...inputs, [side]: data })).toEqual({
        outcome: MergeOutcome.Ambiguous,
      });
    }
  }
);

test('mergeFile keeps Unicode, CRLF and missing final newline in both orders', () => {
  const original = bytes('first\r\nmiddle\r\nlast');
  const a = bytes('😄\r\nmiddle\r\nlast');
  const b = bytes('first\r\nmiddle\r\nend');
  for (const [local, remote] of [
    [a, b],
    [b, a],
  ] as const) {
    expect(
      mergeFile('a.md', { base: original, local, remote }).mergedContent
    ).toEqual(bytes('😄\r\nmiddle\r\nend'));
  }
});

test('canReviewText accepts plain text of any file type that auto-merge refuses', () => {
  const text = bytes('[extensions]\nenabled = true\n');
  expect(canMerge('/.orgnote/extensions.toml', text)).toBe(false);
  expect(canReviewText(text)).toBe(true);
});

test.each([
  ['NUL bytes', new Uint8Array([97, 0, 98])],
  ['invalid UTF-8', new Uint8Array([0xff, 0xfe, 0x41])],
  ['a byte order mark', bytes('\uFEFFtext')],
  ['armored PGP', bytes('-----BEGIN PGP MESSAGE-----\nabc\n')],
  ['more than 512 KiB', new Uint8Array(512 * 1024 + 1).fill(97)],
])('canReviewText refuses %s', (_, content) => {
  expect(canReviewText(content)).toBe(false);
});
