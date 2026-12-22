import { expect, test } from 'vitest';
import { withSyncPathLock } from '../guard';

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
