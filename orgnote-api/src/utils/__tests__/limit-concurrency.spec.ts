import { expect, test } from 'vitest';
import { limitConcurrency } from '../limit-concurrency';

const deferred = () => {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => (resolve = done));
  return { promise, resolve };
};

test('limitConcurrency never runs more tasks than the limit, even when slots are handed over', async () => {
  const limit = limitConcurrency(2);
  const gates = Array.from({ length: 5 }, deferred);
  let active = 0;
  let peak = 0;
  const runs = gates.map((gate) =>
    limit(async () => {
      active++;
      peak = Math.max(peak, active);
      await gate.promise;
      active--;
    })
  );
  for (const gate of gates) {
    await Promise.resolve();
    gate.resolve();
  }
  runs.push(limit(async () => undefined));
  await Promise.all(runs);
  expect(peak).toBe(2);
});

test('limitConcurrency releases the slot after a failure and keeps the error', async () => {
  const limit = limitConcurrency(1);
  const failure = new Error('read failed');
  await expect(limit(async () => Promise.reject(failure))).rejects.toBe(failure);
  await expect(limit(async () => 'next')).resolves.toBe('next');
});

test('limitConcurrency rejects a non-positive limit', () => {
  expect(() => limitConcurrency(0)).toThrow(RangeError);
});
