import { AxiosError, AxiosHeaders } from 'axios';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import type { OrgNotePublishedConfig } from './config.js';
import { commandHandler } from './command-runner.js';

const EXPECTED_FAILURE_EXIT_CODE = 1;
const FATAL_ERROR_MESSAGE = 'ENOENT: /fake/private/path fake-token';

const { getConfigMock, handleCommandMock, profileStatusMock, forgetProfileMock } = vi.hoisted(() => ({
  getConfigMock: vi.fn(),
  handleCommandMock: vi.fn(),
  profileStatusMock: vi.fn(),
  forgetProfileMock: vi.fn(),
}));

vi.mock('./config.js', () => ({ getConfig: getConfigMock }));
vi.mock('./commands/command-handlers.js', () => ({
  CliCommand: { Sync: 'sync', ValidateConfig: 'validate-config' },
  handleCommand: handleCommandMock,
}));
vi.mock('./commands/forget.js', () => ({
  getProfileStatus: profileStatusMock,
  forgetProfile: forgetProfileMock,
  ForgetBlockedError: class extends Error {},
  ProfileChangedError: class extends Error {},
}));
const logger = vi.hoisted(() => ({ error: vi.fn(), warn: vi.fn(), debug: vi.fn() }));
vi.mock('./logger.js', () => ({ getLogger: () => logger }));

const createConfig = (
  overrides: Partial<OrgNotePublishedConfig> = {}
): OrgNotePublishedConfig =>
  ({
    name: 'Test',
    token: 'fake-token',
    rootFolder: '/tmp/orgnote-test',
    ...overrides,
  }) as OrgNotePublishedConfig;

let logDir: string;

beforeEach(() => {
  logDir = mkdtempSync(join(tmpdir(), 'orgnote-cli-test-'));
  process.exitCode = undefined;
  getConfigMock.mockReset();
  handleCommandMock.mockReset();
});

afterEach(() => {
  process.exitCode = undefined;
  vi.unstubAllEnvs();
  rmSync(logDir, { recursive: true, force: true });
});

test('commandHandler leaves exitCode unset when sync succeeds', async () => {
  getConfigMock.mockResolvedValue(createConfig());
  handleCommandMock.mockResolvedValue({ success: true });

  await commandHandler('sync', {});

  expect(process.exitCode).toBeUndefined();
});

test('commandHandler sets exit code 1 when some files failed to sync', async () => {
  getConfigMock.mockResolvedValue(createConfig());
  handleCommandMock.mockResolvedValue({ success: false });

  await commandHandler('sync', {});

  expect(process.exitCode).toBe(EXPECTED_FAILURE_EXIT_CODE);
});

test('commandHandler sets exit code 1 when sync fails fatally', async () => {
  getConfigMock.mockResolvedValue(createConfig());
  handleCommandMock.mockRejectedValue(new Error(FATAL_ERROR_MESSAGE));

  await commandHandler('sync', {});

  expect(process.exitCode).toBe(EXPECTED_FAILURE_EXIT_CODE);
});

test('commandHandler appends fatal error to the existing log file', async () => {
  const logPath = join(logDir, 'sync.log');
  writeFileSync(logPath, 'previous run\n');
  getConfigMock.mockResolvedValue(createConfig({ logPath }));
  handleCommandMock.mockRejectedValue(new Error(FATAL_ERROR_MESSAGE));

  await commandHandler('sync', {});

  const log = readFileSync(logPath, 'utf8');
  expect(log).toContain('previous run');
  expect(log).toContain('Command execution failed');
  expect(log).not.toContain('fake-token');
  expect(log).not.toContain('/fake/private/path');
});

test('commandHandler writes fatal error to a log path inside home', async () => {
  vi.stubEnv('HOME', logDir);
  getConfigMock.mockResolvedValue(createConfig({ logPath: '~/logs/sync.log' }));
  handleCommandMock.mockRejectedValue(new Error(FATAL_ERROR_MESSAGE));

  await commandHandler('sync', {});

  expect(readFileSync(join(logDir, 'logs', 'sync.log'), 'utf8')).toContain('Command execution failed');
});

test('commandHandler sets exit code 1 when config is missing', async () => {
  getConfigMock.mockResolvedValue(null);

  await commandHandler('sync', {});

  expect(process.exitCode).toBe(EXPECTED_FAILURE_EXIT_CODE);
  expect(handleCommandMock).not.toHaveBeenCalled();
});

test('commandHandler sets exit code 1 when command is missing', async () => {
  await commandHandler('', {});

  expect(process.exitCode).toBe(EXPECTED_FAILURE_EXIT_CODE);
  expect(getConfigMock).not.toHaveBeenCalled();
});

test('commandHandler runs validate-config without loading sync config', async () => {
  handleCommandMock.mockResolvedValue({ success: true });

  await commandHandler('validate-config', {});

  expect(handleCommandMock).toHaveBeenCalledWith('validate-config', null, '');
  expect(getConfigMock).not.toHaveBeenCalled();
  expect(process.exitCode).toBeUndefined();
});

test('commandHandler refuses --force before sync or cache mutation', async () => {
  getConfigMock.mockResolvedValue(createConfig());
  await commandHandler('sync', { force: true });
  expect(process.exitCode).toBe(EXPECTED_FAILURE_EXIT_CODE);
  expect(handleCommandMock).not.toHaveBeenCalled();
});

test('commandHandler exits 3 when the locked command finds the profile forgotten', async () => {
  getConfigMock.mockResolvedValue(createConfig());
  handleCommandMock.mockRejectedValue(
    Object.assign(new Error('removed from this device'), { name: 'ProfileForgottenError' })
  );

  await commandHandler('sync', {});

  expect(process.exitCode).toBe(3);
});

test('commandHandler forget --check reports a forgotten profile with exit 3 and changes nothing', async () => {
  getConfigMock.mockResolvedValue(createConfig());
  profileStatusMock.mockReturnValue({ forgotten: true, review: 'review-id' });
  const write = vi.spyOn(process.stdout, 'write').mockReturnValue(true);

  await commandHandler('forget', { check: true });

  expect(process.exitCode).toBe(3);
  expect(write).toHaveBeenCalledWith('{"status":"forgotten","review":"review-id"}\n');
  expect(forgetProfileMock).not.toHaveBeenCalled();
  write.mockRestore();
});

test('commandHandler forget --check leaves exit 0 for an active profile', async () => {
  getConfigMock.mockResolvedValue(createConfig());
  profileStatusMock.mockReturnValue({ forgotten: false, review: 'review-id' });
  const write = vi.spyOn(process.stdout, 'write').mockReturnValue(true);

  await commandHandler('forget', { check: true });

  expect(process.exitCode).toBeUndefined();
  expect(write).toHaveBeenCalledWith('{"status":"active","review":"review-id"}\n');
  write.mockRestore();
});

test('commandHandler forget --check exits 1, not 3, when the profile status cannot be read', async () => {
  getConfigMock.mockResolvedValue(createConfig());
  profileStatusMock.mockImplementation(() => {
    throw Object.assign(new Error('vault unreachable'), { name: 'ProfileStatusUnknownError' });
  });
  const write = vi.spyOn(process.stdout, 'write').mockReturnValue(true);

  await commandHandler('forget', { check: true });

  expect(process.exitCode).toBe(EXPECTED_FAILURE_EXIT_CODE);
  expect(write).toHaveBeenCalledWith('{"status":"unknown"}\n');
  write.mockRestore();
});

test('commandHandler logs the underlying cause at debug level when a command fails', async () => {
  getConfigMock.mockResolvedValue(createConfig());
  const cause = Object.assign(new Error('ENOENT: no such file, open /home/fixture/vault/note.org'), { code: 'ENOENT' });
  handleCommandMock.mockRejectedValue(cause);

  await commandHandler('sync', {});

  expect(logger.error).toHaveBeenCalledWith('Command execution failed: check configuration and filesystem access');
  expect(logger.debug).toHaveBeenCalledWith('Cause: %s', 'Error: ENOENT');
  expect(JSON.stringify(logger.debug.mock.calls)).not.toContain('/home/fixture');
});

test('commandHandler never logs the request credentials of a failed HTTP call', async () => {
  getConfigMock.mockResolvedValue(createConfig());
  const cause = new AxiosError('Request failed with status code 403', 'ERR_BAD_REQUEST', {
    headers: new AxiosHeaders({ Authorization: 'Bearer fixture-secret' }),
  });
  handleCommandMock.mockRejectedValue(cause);

  await commandHandler('sync', {});

  expect(logger.debug).toHaveBeenCalledWith('Cause: %s', 'AxiosError: ERR_BAD_REQUEST');
  expect(JSON.stringify(logger.debug.mock.calls)).not.toContain('fixture-secret');
});
