import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import fs, {
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'os';
import { join } from 'path';

const testPaths = vi.hoisted(() => ({ storeFile: '' }));

vi.mock('../tools/paths.js', () => ({
  getStorePath: () => testPaths.storeFile,
}));

let testDir: string;

beforeEach(() => {
  vi.resetModules();
  testDir = mkdtempSync(join(tmpdir(), 'orgnote-store-'));
  testPaths.storeFile = join(testDir, 'account.json');
});

afterEach(() => {
  vi.restoreAllMocks();
  rmSync(testDir, { recursive: true, force: true });
});

const getCorruptedFiles = (): string[] =>
  readdirSync(testDir).filter((name) => name.includes('.corrupt-'));

test('empty state is quarantined and restored with an empty store', async () => {
  writeFileSync(testPaths.storeFile, '');
  const { initStore } = await import('./store.js');
  const onRecovery = vi.fn();

  const files = initStore('account', onRecovery).get('files');

  expect(files).toEqual({});
  expect(onRecovery).toHaveBeenCalledOnce();
  expect(onRecovery).toHaveBeenCalledWith(expect.stringContaining('.corrupt-'));
  expect(JSON.parse(readFileSync(testPaths.storeFile, 'utf8'))).toEqual({ files: {} });
  expect(getCorruptedFiles()).toHaveLength(1);
});

test('malformed state is preserved before restoring an empty store', async () => {
  const malformedState = '{"files":';
  writeFileSync(testPaths.storeFile, malformedState);
  const { initStore } = await import('./store.js');

  expect(initStore('account').get('files')).toEqual({});

  const [corruptedFile] = getCorruptedFiles();
  expect(corruptedFile).toBeDefined();
  expect(readFileSync(join(testDir, corruptedFile!), 'utf8')).toBe(malformedState);
});

test('invalid state shape is quarantined', async () => {
  writeFileSync(testPaths.storeFile, '{"files":null}');
  const { initStore } = await import('./store.js');

  expect(initStore('account').get('files')).toEqual({});
  expect(getCorruptedFiles()).toHaveLength(1);
});

test('valid state is read without creating a quarantine file', async () => {
  const files = {
    '/note.org': { mtime: 1, size: 2, status: 'synced' as const },
  };
  writeFileSync(testPaths.storeFile, JSON.stringify({ files }));
  const { initStore } = await import('./store.js');

  expect(initStore('account').get('files')).toEqual(files);
  expect(getCorruptedFiles()).toHaveLength(0);
});

test('state writes replace the store without leaving temporary files', async () => {
  const { initStore } = await import('./store.js');
  const state = initStore('account');

  state.set('files', {
    '/note.org': { mtime: 1, size: 2, status: 'synced' },
  });

  expect(JSON.parse(readFileSync(testPaths.storeFile, 'utf8'))).toEqual({
    files: {
      '/note.org': { mtime: 1, size: 2, status: 'synced' },
    },
  });
  expect(readdirSync(testDir).some((name) => name.includes('.tmp-'))).toBe(false);
});


test('createSyncState persists a generation before success and rejects rebinding after restart', async () => {
  const { SyncReviewRequiredError } = await import('orgnote-api');
  const { createSyncState } = await import('../adapters/sync-state.js');
  createSyncState('fake').pinGeneration('gen');
  const resumed = createSyncState('fake');
  expect((await resumed.get()).generation).toBe('gen');
  expect((await resumed.get()).checkpoint).toBeUndefined();
  await resumed.setCheckpoint?.('first', 'gen');
  expect(() => resumed.pinGeneration('other')).toThrow(SyncReviewRequiredError);
  await expect(resumed.setCheckpoint?.('second', 'other')).rejects.toThrow(SyncReviewRequiredError);
  expect(await createSyncState('fake').get()).toMatchObject({ checkpoint: 'first', generation: 'gen' });
});

test('createSyncState rescans changed ignore rules without forgetting reset protection', async () => {
  const { SyncReviewRequiredError } = await import('orgnote-api');
  const { createSyncState } = await import('../adapters/sync-state.js');
  const filtered = createSyncState('fake', ['drafts']);
  filtered.pinGeneration('gen');
  await filtered.setCheckpoint?.('first', 'gen');
  await filtered.saveReplay?.({ checkpoint: 'later', files: [] }, 'gen');
  const expanded = createSyncState('fake');
  expect(await expanded.get()).toEqual({ generation: 'gen', files: {} });
  expect(() => expanded.pinGeneration('other')).toThrow(SyncReviewRequiredError);
  expect((await filtered.get()).replay?.checkpoint).toBe('later');
});

const journal = () => `${testPaths.storeFile}.journal`;
const confirmed = { status: 'synced' as const, mtime: 1, size: 1, version: 1 };

test('createSyncState journals individual changes and replays only complete records on restart', async () => {
  const { createSyncState } = await import('../adapters/sync-state.js');
  const state = createSyncState('test');
  state.pinGeneration('g');
  await state.setFile('/first', confirmed);
  const before = readFileSync(testPaths.storeFile, 'utf8');
  await state.setFile('/second', confirmed);
  await state.removeFile('/first');
  await state.setFile('/second', { ...confirmed, attemptedHash: 'pending' });
  expect(readFileSync(testPaths.storeFile, 'utf8')).toBe(before);
  const log = readFileSync(journal(), 'utf8');
  expect(log.trim().split('\n')).toHaveLength(4);
  writeFileSync(journal(), `${log}{"path":"/second"}`);
  const reopened = createSyncState('test');
  expect(await reopened.get()).toEqual({ generation: 'g', files: {
    '/second': { ...confirmed, attemptedHash: 'pending' },
  } });
  await reopened.setFile('/third', confirmed);
  expect(await createSyncState('test').getFile('/third')).toEqual(confirmed);
});

test('createSyncState ignores an obsolete journal after atomic checkpoint replacement', async () => {
  const { createSyncState } = await import('../adapters/sync-state.js');
  const state = createSyncState('test');
  state.pinGeneration('g');
  await state.setFile('/file', confirmed);
  const obsolete = readFileSync(journal());
  await state.removeFile('/file');
  await state.setCheckpoint?.('next', 'g');
  writeFileSync(journal(), obsolete);
  expect(await createSyncState('test').get()).toEqual({ generation: 'g', checkpoint: 'next', files: {} });
});

test('createSyncState stops on a missing or malformed committed journal', async () => {
  const { createSyncState } = await import('../adapters/sync-state.js');
  await createSyncState('test').setFile('/file', confirmed);
  writeFileSync(journal(), '{}\n');
  const { SyncJournalError } = await import('./journal-error.js');
  const result = createSyncState('test').get();
  await expect(result).rejects.toThrow(SyncJournalError);
  await expect(result).rejects.toMatchObject({ reason: 'corruptRecord' });
  rmSync(journal());
  await expect(createSyncState('test').get()).rejects.toThrow(/ENOENT/);
});

test('createSyncState never advances a checkpoint after a failed journal append', async () => {
  const { createSyncState } = await import('../adapters/sync-state.js');
  const state = createSyncState('test');
  state.pinGeneration('g');
  await state.setFile('/first', confirmed);
  rmSync(journal());
  await expect(state.setFile('/second', confirmed)).rejects.toThrow();
  await expect(state.setCheckpoint?.('next', 'g')).rejects.toThrow();
  expect(JSON.parse(readFileSync(testPaths.storeFile, 'utf8')).feed.checkpoint).toBeUndefined();
});

const failDirectoryFlush = (after = 0) => {
  const flush = fs.fsyncSync;
  const failure = new TypeError('Directory flush failed');
  vi.spyOn(fs, 'fsyncSync').mockImplementation((fd) => {
    if (fs.fstatSync(fd).isDirectory() && after-- === 0) throw failure;
    flush(fd);
  });
  return failure;
};

test.skipIf(process.platform === 'win32')('createSyncState flushes the new journal before publishing its marker', async () => {
  const { createSyncState } = await import('../adapters/sync-state.js');
  const state = createSyncState('test');
  const failure = failDirectoryFlush();
  await expect(state.setFile('/first', confirmed)).rejects.toBe(failure);
  expect(fs.existsSync(testPaths.storeFile)).toBe(false);
  expect(readFileSync(journal(), 'utf8')).toBe('');
});

test.skipIf(process.platform === 'win32')('createSyncState flushes the journal marker before appending', async () => {
  const { createSyncState } = await import('../adapters/sync-state.js');
  const state = createSyncState('test');
  const failure = failDirectoryFlush(1);
  await expect(state.setFile('/first', confirmed)).rejects.toBe(failure);
  expect(JSON.parse(readFileSync(testPaths.storeFile, 'utf8')).journal).toBe(1);
  expect(readFileSync(journal(), 'utf8')).toBe('');
});

test.skipIf(process.platform === 'win32')('createSyncState keeps the journal if the replacement cannot be flushed', async () => {
  const { createSyncState } = await import('../adapters/sync-state.js');
  const state = createSyncState('test');
  state.pinGeneration('g');
  await state.setFile('/first', confirmed);
  const before = readFileSync(journal());
  const failure = failDirectoryFlush();
  await expect(state.setCheckpoint?.('next', 'g')).rejects.toBe(failure);
  expect(JSON.parse(readFileSync(testPaths.storeFile, 'utf8')).feed.checkpoint).toBe('next');
  await expect(state.setFile('/second', confirmed)).rejects.toBe(failure);
  expect(readFileSync(journal())).toEqual(before);
});
