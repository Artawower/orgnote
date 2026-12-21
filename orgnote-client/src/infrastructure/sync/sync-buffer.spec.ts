import { expect, test } from 'vitest';
import type { BufferStore } from 'orgnote-api';
import { isDirtySyncFile } from './sync-buffer';

test('isDirtySyncFile guards saving, edited and emptied buffers until saved', () => {
  const buffer = {
    rawContent: Uint8Array.of(1),
    metadata: { originalRawContent: Uint8Array.of(1) },
    isSaving: false,
  };
  const buffers = {
    getBufferByUri: (uri) => (uri === 'file:///note.org' ? buffer : undefined),
  } as Pick<BufferStore, 'getBufferByUri'>;
  expect(isDirtySyncFile(buffers, '/note.org')).toBe(false);
  buffer.isSaving = true;
  expect(isDirtySyncFile(buffers, '/note.org')).toBe(true);
  buffer.isSaving = false;
  buffer.rawContent[0] = 2;
  expect(isDirtySyncFile(buffers, '/note.org')).toBe(true);
  buffer.rawContent = Uint8Array.of();
  expect(isDirtySyncFile(buffers, '/note.org')).toBe(true);
  expect(isDirtySyncFile(buffers, '/missing.org')).toBe(false);
});
