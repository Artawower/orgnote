import 'fake-indexeddb/auto';
import axios from 'axios';
import Dexie from 'dexie';
import { afterEach, expect, test, vi } from 'vitest';
import { ref } from 'vue';
import {
  createSyncPlan,
  hashContent,
  processDownload,
  processUpload,
  type SyncStateData,
} from 'orgnote-api';
import { SyncApiFactory } from 'orgnote-api/remote-api';
import { createSyncState } from 'src/utils/sync-state';
import { SIMPLE_FS_NAME, useSimpleFs } from '../file-systems/simple-fs';
import { createSyncExecutor } from './sync-executor';

const { syncFilesPut } = vi.hoisted(() => ({ syncFilesPut: vi.fn() }));
vi.mock('src/boot/axios', () => ({ api: {}, sdk: { sync: { syncFilesPut } } }));

type SyncPosition = Pick<SyncStateData, 'generation' | 'checkpoint'>;

const path = '/note.org';
const serverTime = '2026-01-01T00:00:00Z';
const content = '* Draft\nSecond save\n';
const generation = 'fixture';

const echoedChange = (contentHash: string, position: SyncPosition) => {
  const changes = [{ path, version: 2, updatedAt: serverTime, deleted: false, contentHash }];
  const data = { data: { serverTime, changes, hasMore: false, ...position } };
  const http = axios.create({
    adapter: async (config) => ({ config, data, status: 200, statusText: 'OK', headers: {} }),
  });
  return SyncApiFactory(undefined, '', http);
};

afterEach(async () => {
  vi.restoreAllMocks();
  await Dexie.delete(SIMPLE_FS_NAME);
});

const protocols = [
  { name: 'legacy', position: {} },
  { name: 'v2', position: { generation, checkpoint: 'p2' } },
];

const interruptedSave = async (position: SyncPosition) => {
  const fs = useSimpleFs();
  await fs.init?.({});
  await fs.writeFile(path, content);
  const write = vi.spyOn(fs, 'writeFile');
  const contentHash = await hashContent(new TextEncoder().encode(content));
  const saved = ref<SyncStateData>({ files: {}, generation: position.generation });
  const state = createSyncState(saved);
  const previous = new TextEncoder().encode('* Draft\n');
  await state.setFile(path, {
    status: 'synced', version: 1, mtime: 1, size: previous.length, contentHash: await hashContent(previous),
  });
  const executor = createSyncExecutor(position.generation);
  const file = { path, mtime: 2, size: content.length, contentHash, expectedVersion: 1 };
  const failure = new Error('Lost acknowledgement');
  syncFilesPut.mockRejectedValueOnce(failure);
  await expect(processUpload(file, { fs, state, executor, serverTime })).rejects.toThrow(failure);
  expect(await state.getFile(path)).toMatchObject({ attemptedHash: contentHash, version: 1 });
  const restored = createSyncState(ref<SyncStateData>(JSON.parse(JSON.stringify(saved.value))));
  return { fs, write, state: restored, contentHash };
};

test.each(protocols)(
  'createSyncExecutor recovers a lost $name acknowledgement without rewriting the note',
  async ({ position }) => {
    const { fs, write, state, contentHash } = await interruptedSave(position);
    const api = echoedChange(contentHash, position);
    const plan = await createSyncPlan({ fs, api, state, rootPath: '/', enableContentHashCheck: true });
    expect(plan.toUpload).toHaveLength(0);
    expect(plan.toDownload).toHaveLength(1);
    const executor = createSyncExecutor(plan.generation);
    await processDownload(plan.toDownload[0]!, { fs, state, executor, serverTime });
    const confirmed = await state.getFile(path);
    expect(confirmed).toMatchObject({ status: 'synced', version: 2, contentHash });
    expect(confirmed?.attemptedHash).toBeUndefined();
    expect(write).not.toHaveBeenCalled();
    expect(await fs.readFile(path)).toBe(content);
  },
);
