import type { Buffer } from 'orgnote-api';
import { toRaw } from 'vue';

const instanceKeys = new WeakMap<Buffer, string>();
let nextInstanceId = 0;

export const getBufferInstanceKey = (buffer: Buffer): string => {
  const raw = toRaw(buffer);
  const existing = instanceKeys.get(raw);
  if (existing) return existing;
  nextInstanceId += 1;
  const key = `buffer-instance-${nextInstanceId}`;
  instanceKeys.set(raw, key);
  return key;
};
