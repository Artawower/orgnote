import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import type { OrgNotePublishedConfig } from './config.js';
import { commandHandler } from './command-runner.js';

const EXPECTED_FAILURE_EXIT_CODE = 1;
const FATAL_ERROR_MESSAGE = 'ENOENT: /fake/private/path fake-token';

const { getConfigMock, handleCommandMock } = vi.hoisted(() => ({
  getConfigMock: vi.fn(),
  handleCommandMock: vi.fn(),
}));

vi.mock('./config.js', () => ({ getConfig: getConfigMock }));
vi.mock('./commands/command-handlers.js', () => ({
  CliCommand: { Sync: 'sync', ValidateConfig: 'validate-config' },
  handleCommand: handleCommandMock,
}));
vi.mock('./logger.js', () => ({
  getLogger: () => ({ error: vi.fn(), warn: vi.fn(), debug: vi.fn() }),
}));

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
