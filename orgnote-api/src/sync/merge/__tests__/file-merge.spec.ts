import { expect, test } from 'vitest';
import { textToUint8Array as bytes } from '../../../utils/binary';
import { MergeOutcome } from '../../types';
import { mergeFile } from '../file-merge';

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
