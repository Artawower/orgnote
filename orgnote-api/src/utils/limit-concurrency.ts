import { to } from './to-error';

// Shares one concurrency budget across recursive or unrelated callers.
export const limitConcurrency = (limit: number) => {
  if (!Number.isInteger(limit) || limit <= 0)
    throw new RangeError('limit must be a positive integer');
  let active = 0;
  const waiting: Array<() => void> = [];
  const acquire = async () => {
    if (active < limit) {
      active++;
      return;
    }
    await new Promise<void>((resolve) => waiting.push(resolve));
  };
  // A released slot passes straight to the next waiter, so active never exceeds limit.
  const release = () => {
    const next = waiting.shift();
    if (next) next();
    else active--;
  };
  return async <T>(run: () => Promise<T>): Promise<T> => {
    await acquire();
    const result = await to(run)();
    release();
    if (result.isErr()) throw result.error;
    return result.value;
  };
};
