import { expect, test } from 'vitest';
import { textToUint8Array } from '../../../utils/binary';
import { hasConflictMarkers } from '../conflict-markers';

const detect = (s: string) =>
  hasConflictMarkers('/note.org', textToUint8Array(s));

test('hasConflictMarkers recognizes Git, diff3, CRLF and custom marker widths', () => {
  expect(
    detect(
      '<<<<<<< HEAD\r\na\r\n||||||| base\r\nb\r\n=======\r\nc\r\n>>>>>>> topic'
    )
  ).toBe(true);
  expect(detect('before\n<<<<<<<<\n========\n>>>>>>>>\nafter')).toBe(true);
});

test('hasConflictMarkers ignores partial, inline, misordered and binary examples', () => {
  expect(detect('<<<<<<< HEAD\n=======')).toBe(false);
  expect(detect('text <<<<<<< HEAD\n=======\n>>>>>>> topic')).toBe(false);
  expect(detect('=======\n<<<<<<<\n>>>>>>>')).toBe(false);
  expect(detect('<<<<<<<\n========\n>>>>>>>')).toBe(false);
  expect(detect('<<<<<<<\n=======\n>>>>>>>\n\0')).toBe(false);
});
