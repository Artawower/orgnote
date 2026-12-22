import { expect, test, vi } from 'vitest';
import type { QueueRepository } from 'orgnote-api';
import { SYNC_QUEUE_ID } from 'src/constants/queue-ids';
import { createQueueRuntime } from './better-queue-runtime';

vi.mock('src/boot/logger', () => ({ logger: { error: vi.fn() } }));

test('createQueueRuntime keeps active and waiting sync tasks private to the owning tab', async () => {
  const repository = {} as QueueRepository;
  const release = Promise.withResolvers<void>();
  const finished = Promise.withResolvers<void>();
  const seen: string[] = [];
  const owner = createQueueRuntime<string>(SYNC_QUEUE_ID, {
    concurrent: 1,
    process: ({ payload }, callback) => {
      seen.push(payload);
      void release.promise.then(() => {
        callback();
        if (payload === 'second') finished.resolve();
      });
    },
  }, repository);
  await owner.add('first');
  await owner.add('second');
  const stolen = vi.fn();
  const other = createQueueRuntime(SYNC_QUEUE_ID, { process: stolen }, repository);
  release.resolve();
  await finished.promise;
  expect(stolen).not.toHaveBeenCalled();
  expect(seen).toEqual(['first', 'second']);
  owner.destroy();
  other.destroy();
});
