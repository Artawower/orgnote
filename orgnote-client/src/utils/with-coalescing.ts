export const withCoalescing = (fn: () => Promise<void>): (() => Promise<void>) => {
  let running: Promise<void> | undefined;
  let pending = false;

  const drain = async (): Promise<void> => {
    try {
      do {
        pending = false;
        await fn();
      } while (pending);
    } finally {
      running = undefined;
    }
  };

  return () => {
    if (running) pending = true;
    else running = drain();
    return running;
  };
};
