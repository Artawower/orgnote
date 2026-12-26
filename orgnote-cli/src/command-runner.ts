import { getLogger } from './logger.js';
import { OrgNotePublishedConfig, getConfig } from './config.js';
import { CliCommand, handleCommand } from './commands/command-handlers.js';
import { appendFileSync, existsSync, mkdirSync, writeFileSync } from 'fs';
import { dirname } from 'path';
import { resolveHome } from './tools/with-home-dir.js';
import { prettifyHttpError } from './tools/prettify-http-error.js';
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
  if (options.force) {
    getLogger().error(
      'Unsafe cache reset disabled. Run sync without --force to preserve unresolved work.'
    );
    process.exitCode = EXIT_CODE_FAILURE;
    return;
  }
  if (command === 'conflicts') {
    const { runConflictCommand } = await import('./commands/conflicts.js');
    const result = await to(runConflictCommand)(config, options);
    if (result.isErr()) {
      const stale = result.error.name === 'SyncReplanError';
      process.stderr.write(JSON.stringify({ status: stale ? 'needs-review' : 'failed' }) + '\n');
      process.exitCode = EXIT_CODE_FAILURE;
    } else process.stdout.write(JSON.stringify(result.value) + '\n');
    return;
  }
  createLogFile(config);

  const result = await to(() =>
    handleCommand(command as CliCommand, config, config.rootFolder, options.reviewDeletions)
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

function reportCommandError(
  error: unknown,
  config: OrgNotePublishedConfig
): void {
  const logger = getLogger(config);
  const message = `Command execution failed: ${prettifyHttpError(error)}`;
  logger.error(message);
  if (config.logPath) {
    appendFileSync(resolveHome(config.logPath), `${message}\n`);
  }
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
