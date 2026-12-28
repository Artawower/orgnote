import { mkdtempSync, rmSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { withSyncLock, SyncBusyError } from '../sync-lock.js';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { OrgNotePublishedConfig } from '../config.js';
import type { SyncStats } from './sync.js';
import { backupDirectory } from '../backup.js';
import { CliCommand, handleCommand } from './command-handlers.js';

const { syncFilesMock, settleMock } = vi.hoisted(() => ({ syncFilesMock: vi.fn(), settleMock: vi.fn() }));

vi.mock('./sync.js', () => ({ syncFiles: syncFilesMock }));
vi.mock('./conflicts.js', () => ({ settleConflictsAlreadyEqual: settleMock }));
vi.mock('../backup.js', () => ({ backupDirectory: vi.fn() }));

const config = {
  name: 'Test',
  backupCount: 2,
  backupDir: '/tmp/fake-backups',
  rootFolder: '/tmp/orgnote-test',
  remoteAddress: 'https://example.invalid/api',
  token: 'fake-token',
} as OrgNotePublishedConfig;

const createStats = (errors: number): SyncStats => ({
  uploaded: 1,
  downloaded: 0,
  deletedLocal: 0,
  deletedRemote: 0,
  errors,
});

beforeEach(() => {
  config.rootFolder = mkdtempSync(join(tmpdir(), 'test-sync-'));
  vi.stubEnv('HOME', config.rootFolder);
  vi.clearAllMocks();
  syncFilesMock.mockReset();
});

afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(config.rootFolder, { recursive: true, force: true });
});

test('handleCommand reports success when sync has no errors', async () => {
  syncFilesMock.mockResolvedValue(createStats(0));

  const result = await handleCommand(CliCommand.Sync, config, config.rootFolder);

  expect(result).toEqual({ success: true });
  expect(backupDirectory).toHaveBeenCalledWith(config.rootFolder, config.backupDir, 2);
});

test('handleCommand reports failure when some files failed to sync', async () => {
  syncFilesMock.mockResolvedValue(createStats(2));

  const result = await handleCommand(CliCommand.Sync, config, config.rootFolder);

  expect(result).toEqual({ success: false });
});

test('handleCommand rejects when sync fails before executing the plan', async () => {
  syncFilesMock.mockRejectedValue(new Error('ENOENT: stat failed'));

  await expect(
    handleCommand(CliCommand.Sync, config, config.rootFolder)
  ).rejects.toThrow('ENOENT: stat failed');
});

test('handleCommand rejects when config is missing', async () => {
  await expect(handleCommand(CliCommand.Sync, null, '')).rejects.toThrow(
    'Config is required for this command'
  );
  expect(syncFilesMock).not.toHaveBeenCalled();
});


test('handleCommand rejects an alias of a busy root before backup, then releases the lock', async () => {
  const alias = join(config.rootFolder, 'alias');
  symlinkSync(config.rootFolder, alias, 'junction');
  const other = { ...config, name: 'other', rootFolder: alias };
  await withSyncLock(config.rootFolder, async () => {
    await expect(handleCommand(CliCommand.Sync, other, alias)).rejects.toThrow(SyncBusyError);
    expect(backupDirectory).not.toHaveBeenCalled();
    expect(syncFilesMock).not.toHaveBeenCalled();
  });
  syncFilesMock.mockResolvedValue(createStats(0));
  expect(await handleCommand(CliCommand.Sync, other, alias)).toEqual({ success: true });
});

test('handleCommand closes conflicts the server already matches before planning a sync', async () => {
  const order: string[] = [];
  settleMock.mockImplementation(async () => void order.push('settle'));
  syncFilesMock.mockImplementation(async () => {
    order.push('sync');
    return createStats(0);
  });

  await handleCommand(CliCommand.Sync, config, config.rootFolder);

  expect(order).toEqual(['settle', 'sync']);
  expect(settleMock).toHaveBeenCalledWith(config);
});
