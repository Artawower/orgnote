import { expect, test } from 'vitest';
import { withSyncPathLock, withSyncPathLocks } from '../guard';

test('withSyncPathLock releases the next writer after an error without changing the error', async () => {
  const failure = new Error('write failed');
  const events: string[] = [];
  const first = withSyncPathLock('/Note.org', async () => {
    await Promise.resolve();
    events.push('first');
    throw failure;
  });
  const second = withSyncPathLock('note.org', async () =>
    events.push('second')
  );
  await expect(first).rejects.toBe(failure);
  await expect(second).resolves.toBe(2);
  expect(events).toEqual(['first', 'second']);
});

test('withSyncPathLocks serializes with writers on any of its paths', async () => {
  const order: string[] = [];
  let releaseFirst!: () => void;
  const first = withSyncPathLock('/b.org', async () => {
    order.push('b:start');
    await new Promise<void>((resolve) => (releaseFirst = resolve));
    order.push('b:end');
  });

  const both = withSyncPathLocks(['/a.org', '/B.org'], async () => {
    order.push('both');
  });
  await Promise.resolve();
  releaseFirst();
  await Promise.all([first, both]);

  expect(order).toEqual(['b:start', 'b:end', 'both']);
});

test('withSyncPathLocks takes locks in the same order for swapped paths', async () => {
  const results = await Promise.all([
    withSyncPathLocks(['/x.org', '/y.org'], async () => 'xy'),
    withSyncPathLocks(['/y.org', '/x.org'], async () => 'yx'),
  ]);

  expect(results).toEqual(['xy', 'yx']);
});

test('withSyncPathLocks treats paths that differ only by case as one lock', async () => {
  expect(await withSyncPathLocks(['/a.org', '/A.org'], async () => 'once')).toBe('once');
});

test('withSyncPathLocks does not wait on itself for paths equal only after case folding', async () => {
  const result = await withSyncPathLocks(['/J\u030c.org', '/\u01f0.org'], async () => 'done');

  expect(result).toBe('done');
  expect(await withSyncPathLock('/\u01f0.org', async () => 'free')).toBe('free');
});
