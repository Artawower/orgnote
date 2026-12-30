import type { Buffer } from 'orgnote-api';
import { reactive } from 'vue';
import { expect, test } from 'vitest';
import { getBufferInstanceKey } from './buffer-instance-key';

const fakeBuffer = (): Buffer => ({ uri: 'file://a.org' }) as Buffer;

test('getBufferInstanceKey keeps the key when the buffer uri changes', () => {
  const buffer = reactive({ uri: 'file://a.org' }) as Buffer;
  const before = getBufferInstanceKey(buffer);

  buffer.uri = 'file://b.org';

  expect(getBufferInstanceKey(buffer)).toBe(before);
});

test('getBufferInstanceKey gives different buffers different keys', () => {
  expect(getBufferInstanceKey(fakeBuffer())).not.toBe(getBufferInstanceKey(fakeBuffer()));
});

test('getBufferInstanceKey returns the same key for a reactive proxy and its raw object', () => {
  const raw = fakeBuffer();

  expect(getBufferInstanceKey(reactive(raw) as Buffer)).toBe(getBufferInstanceKey(raw));
});
