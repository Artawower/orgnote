import { to } from 'orgnote-api/utils';

export const withCoalescing = (fn: () => Promise<void>): (() => Promise<void>) => {
  let running: Promise<void> | undefined;
  let pending = false;

  const execute = async (): Promise<void> => {
    pending = false;
    const result = await to(fn)();
    if (result.isOk() && pending) return execute();
    running = undefined;
    if (result.isErr()) throw result.error;
  };

  return () => {
    if (running) pending = true;
    else running = execute();
    return running;
  };
};
