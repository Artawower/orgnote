// Synthetic planner benchmark: `bun scripts/benchmark-sync-scan.ts [1000 10000]`.
// The vault lives in memory, so numbers compare scan strategies, not real disks.
import type { DiskFile, FileSystem } from '../src/models/file-system';
import { createSyncPlan } from '../src/sync/create-sync-plan';
import { createMemorySyncState } from '../src/sync/memory-state';
import type { SyncApi, SyncedFile } from '../src/sync/types';
import { hashContent } from '../src/sync/utils/content-hash';

const FILE_SIZE = 1024;
const FILES_PER_DIR = 50;
const OLD_MTIME = Date.now() - 86_400_000;

interface Counters {
  reads: number;
  bytes: number;
  dirReads: number;
  active: number;
  peak: number;
}

const tick = () => new Promise<void>((resolve) => setImmediate(resolve));

const createVault = (count: number) => {
  const files = new Map<string, { bytes: Uint8Array; mtime: number }>();
  for (let i = 0; i < count; i++) {
    const dir = `/d${Math.floor(i / FILES_PER_DIR)}`;
    const bytes = new Uint8Array(FILE_SIZE).fill(i % 251);
    files.set(`${dir}/n${i}.org`, { bytes, mtime: OLD_MTIME });
  }
  return files;
};

const createFs = (vault: ReturnType<typeof createVault>, c: Counters) => {
  const track = async <T>(run: () => T): Promise<T> => {
    c.active++;
    c.peak = Math.max(c.peak, c.active);
    await tick();
    c.active--;
    return run();
  };
  const entry = (path: string, type: DiskFile['type']): DiskFile => {
    const file = vault.get(path);
    const name = path.slice(path.lastIndexOf('/') + 1);
    return { name, path, type, size: file?.bytes.length ?? 0, mtime: file?.mtime ?? OLD_MTIME };
  };
  const readDir = (dir: string) =>
    track(() => {
      c.dirReads++;
      const prefix = dir === '/' ? '/' : `${dir}/`;
      const children = new Map<string, DiskFile['type']>();
      for (const path of vault.keys()) {
        if (!path.startsWith(prefix)) continue;
        const [name, ...rest] = path.slice(prefix.length).split('/');
        children.set(`${prefix}${name}`, rest.length ? 'directory' : 'file');
      }
      return [...children].map(([path, type]) => entry(path, type));
    });
  const readFile = (path: string) =>
    track(() => {
      const bytes = vault.get(path)!.bytes;
      c.reads++;
      c.bytes += bytes.length;
      return bytes;
    });
  // SAFETY: the planner only calls readDir and readFile on this fake.
  return { readDir, readFile } as unknown as FileSystem;
};

// SAFETY: the planner only calls syncChangesGet on this fake.
const api = {
  syncChangesGet: async () => ({
    data: { data: { changes: [], hasMore: false, serverTime: new Date().toISOString() } },
  }),
} as unknown as SyncApi;

const syncedState = async (vault: ReturnType<typeof createVault>) => {
  const files: Record<string, SyncedFile> = {};
  for (const [path, { bytes, mtime }] of vault) {
    files[path] = {
      mtime,
      size: bytes.length,
      contentHash: await hashContent(bytes),
      version: 1,
      status: 'synced',
      syncedAt: new Date(OLD_MTIME).toISOString(),
    };
  }
  return files;
};

const measureStalls = () => {
  let last = performance.now();
  let worst = 0;
  let running = true;
  const loop = () => {
    const now = performance.now();
    worst = Math.max(worst, now - last);
    last = now;
    if (running) setTimeout(loop, 0);
  };
  setTimeout(loop, 0);
  return () => {
    running = false;
    // The planner's final synchronous stretch ends no sampled gap, so close it here.
    return Math.max(worst, performance.now() - last);
  };
};

const run = async (
  vault: ReturnType<typeof createVault>,
  files: Record<string, SyncedFile>,
  options: { reuseVerifiedHashes: boolean; changedPaths?: string[] }
) => {
  const c: Counters = { reads: 0, bytes: 0, dirReads: 0, active: 0, peak: 0 };
  const state = createMemorySyncState({ files });
  const stop = measureStalls();
  const started = performance.now();
  const plan = await createSyncPlan({
    fs: createFs(vault, c),
    api,
    state,
    rootPath: '/',
    ...options,
  });
  const elapsed = performance.now() - started;
  const stall = stop();
  const { dirReads, reads, bytes, peak } = c;
  return { reads, bytes, dirReads, peak, ms: Math.round(elapsed), stallMs: Math.round(stall), uploads: plan.toUpload.length };
};

const edit = (vault: ReturnType<typeof createVault>, path: string, mtime: number) => {
  const file = vault.get(path)!;
  vault.set(path, { bytes: new Uint8Array(file.bytes.length).fill(255), mtime });
};

const benchmark = async (count: number) => {
  const vault = createVault(count);
  const synced = await syncedState(vault);
  const target = vault.keys().next().value!;
  const rows: Record<string, unknown> = {};
  for (const reuse of [false, true]) {
    const options = { reuseVerifiedHashes: reuse };
    const mode = reuse ? 'incremental' : 'full';
    rows[`cold/${mode}`] = await run(vault, {}, options);
    rows[`unchanged/${mode}`] = await run(vault, synced, options);
    const saved = createVault(count);
    edit(saved, target, Date.now() - 10_000);
    rows[`single save/${mode}`] = await run(saved, synced, options);
    const dropped = createVault(count);
    edit(dropped, target, OLD_MTIME);
    rows[`same-mtime edit/${mode}`] = await run(dropped, synced, options);
    if (reuse) rows['same-mtime edit/watched'] = await run(dropped, synced, { ...options, changedPaths: [target] });
  }
  console.log(`\n${count} files`);
  console.table(rows);
};

const sizes = process.argv.slice(2).map(Number);
for (const size of sizes.length ? sizes : [1000, 10000]) await benchmark(size);
