import { afterEach, expect, test, vi } from 'vitest';
import { withCoalescing } from 'src/utils/with-coalescing';
import { retrySyncCycle, withSyncWriter } from './sync-cycle';

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

test('withCoalescing completes every caller only after the pending comparison', async () => {
  const first = Promise.withResolvers<void>();
  const next = Promise.withResolvers<void>();
  const run = vi.fn().mockReturnValueOnce(first.promise).mockReturnValueOnce(next.promise);
  const sync = withCoalescing(run);
  const finished = vi.fn();
  const callers = [sync(), sync(), sync()].map((p) => p.then(finished));
  first.resolve();
  await vi.waitFor(() => expect(run).toHaveBeenCalledTimes(2));
  expect(finished).not.toHaveBeenCalled();
  next.resolve();
  await Promise.all(callers);
  expect(finished).toHaveBeenCalledTimes(3);
});

const failure = (status: number) => Object.assign(new Error('request failed'), {
  isAxiosError: true, response: { status },
});

test('retrySyncCycle backs off twice for a transient queue failure and then reports it', async () => {
  vi.useFakeTimers();
  const error = new Error('queue failed', { cause: failure(503) });
  const run = vi.fn().mockRejectedValue(error);
  const done = expect(retrySyncCycle(run)).rejects.toBe(error);
  await vi.advanceTimersByTimeAsync(499);
  expect(run).toHaveBeenCalledOnce();
  await vi.advanceTimersByTimeAsync(1501);
  await done;
  expect(run).toHaveBeenCalledTimes(3);
});

test('retrySyncCycle does not replay a quota failure', async () => {
  const run = vi.fn().mockRejectedValue(failure(507));
  await expect(retrySyncCycle(run)).rejects.toThrow('request failed');
  expect(run).toHaveBeenCalledOnce();
});

test('withSyncWriter serializes independent callers through the same Web Lock', async () => {
  let tail = Promise.resolve();
  const request = vi.fn((_key: string, fn: () => Promise<void>) => (tail = tail.then(fn)));
  vi.stubGlobal('navigator', { locks: { request } });
  const first = Promise.withResolvers<void>();
  const second = vi.fn(async () => undefined);
  const a = withSyncWriter(() => first.promise);
  const b = withSyncWriter(second);
  await Promise.resolve();
  expect(second).not.toHaveBeenCalled();
  first.resolve();
  await Promise.all([a, b]);
  expect(second).toHaveBeenCalledOnce();
  expect(request.mock.calls[0]?.[0]).toBe(request.mock.calls[1]?.[0]);
});
