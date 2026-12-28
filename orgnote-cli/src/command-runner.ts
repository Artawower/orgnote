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
const EXIT_CODE_FORGOTTEN = 3;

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
  if (command === 'forget') return runForget(config, options);
  if (command === 'conflicts') {
    const { runConflictCommand } = await import('./commands/conflicts.js');
    const result = await to(runConflictCommand)(config, options);
    if (result.isErr() && isForgotten(result.error)) return refuseForgotten(result.error);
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

  if (result.isErr() && isForgotten(result.error)) return refuseForgotten(result.error);
  if (result.isErr()) {
    reportCommandError(result.error, config);
    process.exitCode = EXIT_CODE_FAILURE;
    return;
  }

  if (!result.value.success) {
    process.exitCode = EXIT_CODE_FAILURE;
  }
}

const isForgotten = (error: unknown): error is Error =>
  error instanceof Error && error.name === 'ProfileForgottenError';

function refuseForgotten(error: Error): void {
  getLogger().error(error.message);
  process.exitCode = EXIT_CODE_FORGOTTEN;
}

const FORGET_FAILED = 'Could not finish removing local data. Run forget again.';

async function checkForgotten(config: OrgNotePublishedConfig): Promise<void> {
  const { getProfileStatus } = await import('./commands/forget.js');
  const profile = to(() => getProfileStatus(config))();
  if (profile.isErr()) {
    process.stdout.write(JSON.stringify({ status: 'unknown' }) + '\n');
    process.exitCode = EXIT_CODE_FAILURE;
    return;
  }
  const { forgotten, review } = profile.value;
  process.stdout.write(JSON.stringify({ status: forgotten ? 'forgotten' : 'active', review }) + '\n');
  if (forgotten) process.exitCode = EXIT_CODE_FORGOTTEN;
}

async function runForget(config: OrgNotePublishedConfig, options: CliArguments): Promise<void> {
  if (options.check) return checkForgotten(config);
  const { forgetProfile, ForgetBlockedError, ProfileChangedError } = await import('./commands/forget.js');
  const { withSyncLock, SyncBusyError } = await import('./sync-lock.js');
  const forgetOptions = {
    discardUnsynced: options.discardUnsynced,
    expectedReview: options.review,
    expectedDiscard: options.discardReview,
  };
  const result = await to(() =>
    withSyncLock(config.rootFolder, () => forgetProfile(config, forgetOptions))
  )();
  if (result.isOk()) {
    process.stdout.write(JSON.stringify(result.value) + '\n');
    return;
  }
  const { error } = result;
  const blocked = error instanceof ForgetBlockedError;
  const changed = error instanceof ProfileChangedError;
  // Raw file-system errors carry local paths, so only messages written for users are shown.
  const message = blocked || changed || error instanceof SyncBusyError ? error.message : FORGET_FAILED;
  const summary = blocked ? { ...error.summary, discard: error.discard } : {};
  const status = blocked ? 'blocked' : changed ? 'changed' : 'failed';
  process.stderr.write(JSON.stringify({ status, message, ...summary }) + '\n');
  process.exitCode = EXIT_CODE_FAILURE;
}

// Name and code only: HTTP errors carry the bearer token and file-system messages carry local paths.
const describeCause = (error: unknown): string => {
  if (!(error instanceof Error)) return typeof error;
  const code = (error as { code?: unknown }).code;
  return typeof code === 'string' ? `${error.name}: ${code}` : error.name;
};

function reportCommandError(
  error: unknown,
  config: OrgNotePublishedConfig
): void {
  const logger = getLogger(config);
  const message = `Command execution failed: ${prettifyHttpError(error)}`;
  logger.error(message);
  logger.debug('Cause: %s', describeCause(error));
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
