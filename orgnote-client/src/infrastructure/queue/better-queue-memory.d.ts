declare module 'better-queue-memory' {
  import type { Store } from 'better-queue';
  const MemoryStore: new <T>() => Store<T>;
  export default MemoryStore;
}
