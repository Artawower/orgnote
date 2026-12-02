import { getLogger } from './logger.js';
import { OrgNotePublishedConfig, getConfig } from './config.js';
import { CliCommand, handleCommand } from './commands/command-handlers.js';
import { initStore } from './store/store.js';
import { appendFileSync, existsSync, mkdirSync, writeFileSync } from 'fs';
import { dirname } from 'path';
import { resolveHome } from './tools/with-home-dir.js';
import { prettifyHttpError } from './tools/prettify-http-error.js';
import { AxiosError } from 'axios';
import type { CliArguments } from './cli.js';
import { to } from 'orgnote-api/utils';

const EXIT_CODE_FAILURE = 1;

export async function commandHandler(
  command: string,
  options: CliArguments
): Promise<void> {
  if (!command) {
    getLogger().error('No command provided');
    process.exitCode = EXIT_CODE_FAILURE;
    return;
  }

  if (command === CliCommand.ValidateConfig) {
    await handleCommand(CliCommand.ValidateConfig, null, '');
    return;
  }

  const config = await getConfig(
    { debug: options.debug, rootFolder: options.rootFolder },
    options.account
  );

  if (!config) {
    process.exitCode = EXIT_CODE_FAILURE;
    return;
  }

  await runConfiguredCommand(command, config, options);
}

async function runConfiguredCommand(
  command: string,
  config: OrgNotePublishedConfig,
  options: CliArguments
): Promise<void> {
  prepareRun(config, options);

  const result = await to(() =>
    handleCommand(command as CliCommand, config, config.rootFolder)
  )();

  if (result.isErr()) {
    reportCommandError(result.error, config);
    process.exitCode = EXIT_CODE_FAILURE;
    return;
  }

  if (!result.value.success) {
    process.exitCode = EXIT_CODE_FAILURE;
  }
}

function prepareRun(
  config: OrgNotePublishedConfig,
  options: CliArguments
): void {
  const logger = getLogger(config);
  const { clear } = initStore(config.name);
  if (options.force) {
    logger.warn('Force sync enabled. All cache will be cleared.');
    clear();
  }

  logger.debug('Current configuration: \n%o', getPrettyConfig(config));
  createLogFile(config);
}

function reportCommandError(
  error: unknown,
  config: OrgNotePublishedConfig
): void {
  const logger = getLogger(config);
  if (error instanceof AxiosError) {
    logger.error(`Command execution failed: ${prettifyHttpError(error)}`);
  } else {
    logger.error('Command execution failed: %o', error);
  }
  if (config.logPath) {
    appendFileSync(resolveHome(config.logPath), `${String(error)}\n`);
  }
}

function getPrettyConfig(
  config: OrgNotePublishedConfig
): Partial<OrgNotePublishedConfig> {
  return {
    ...config,
    token: config.token ? '********' : 'NO TOKEN PROVIDED',
  };
}

function createLogFile(config: OrgNotePublishedConfig): void {
  const logger = getLogger(config);
  if (!config.logPath) {
    logger.debug(`No log file provided`);
    return;
  }
  const logPath = resolveHome(config.logPath);
  if (existsSync(logPath)) {
    return;
  }
  mkdirSync(dirname(logPath), { recursive: true });
  writeFileSync(logPath, '');
}
