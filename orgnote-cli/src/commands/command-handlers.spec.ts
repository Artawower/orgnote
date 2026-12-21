import { beforeEach, expect, test, vi } from 'vitest';
import type { OrgNotePublishedConfig } from '../config.js';
import type { SyncStats } from './sync.js';
import { backupDirectory } from '../backup.js';
import { CliCommand, handleCommand } from './command-handlers.js';

const { syncFilesMock } = vi.hoisted(() => ({ syncFilesMock: vi.fn() }));

vi.mock('./sync.js', () => ({ syncFiles: syncFilesMock }));
vi.mock('../backup.js', () => ({ backupDirectory: vi.fn() }));

const config = {
  name: 'Test',
  backupCount: 2,
  backupDir: '/tmp/fake-backups',
  rootFolder: '/tmp/orgnote-test',
} as OrgNotePublishedConfig;

const createStats = (errors: number): SyncStats => ({
  uploaded: 1,
  downloaded: 0,
  deletedLocal: 0,
  deletedRemote: 0,
  errors,
});

beforeEach(() => {
  syncFilesMock.mockReset();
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
