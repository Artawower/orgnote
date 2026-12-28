import { withSyncLock } from '../sync-lock.js';
import { createInterface } from 'node:readline';
import type { PlannedDeletion } from 'orgnote-api';
import { OrgNotePublishedConfig } from '../config.js';
import { backupDirectory } from '../backup.js';
import { validateConfig } from './validate-config.js';
import { syncFiles } from './sync.js';
import { settleConflictsAlreadyEqual } from './conflicts.js';
import { assertProfileNotForgotten } from './forget.js';

export enum CliCommand {
  Sync = 'sync',
  ValidateConfig = 'validate-config',
}

export interface CommandResult {
  success: boolean;
}

type CommandHandlerFn = (
  config: OrgNotePublishedConfig | null,
  reviewDeletions?: boolean
) => Promise<CommandResult>;

const commands: Record<string, CommandHandlerFn> = {};

const registerCommand = (command: CliCommand, handler: CommandHandlerFn) => {
  commands[command] = handler;
};

const DELETE_CONFIRMATION = 'DELETE';
const DELETE_PROMPT = `Type ${DELETE_CONFIRMATION} to confirm these deletions [cancel]: `;

async function confirmDeletions(
  held: readonly PlannedDeletion[]
): Promise<boolean> {
  const { stdin, stdout } = process;
  if (!stdin.isTTY || !stdout.isTTY) return false;
  held.forEach((file) => {
    const target = file.localHash
      ? 'local'
      : 'remote (server and other devices)';
    stdout.write(
      `Delete ${target}: ${JSON.stringify(file.path)} (version ${file.version})\n`
    );
  });
  const prompt = createInterface({ input: stdin, output: stdout });
  return new Promise<boolean>((resolve) => {
    prompt.once('close', () => resolve(false));
    prompt.question(DELETE_PROMPT, (answer) => {
      resolve(answer === DELETE_CONFIRMATION);
      prompt.close();
    });
  });
}

registerCommand(
  CliCommand.Sync,
  async (config, reviewDeletions): Promise<CommandResult> => {
    if (!config) {
      throw new Error('Config is required for sync');
    }
    await settleConflictsAlreadyEqual(config);
    const stats = await syncFiles(
      config,
      reviewDeletions ? confirmDeletions : undefined
    );
    if (process.stdout.isTTY) {
      stats.snapshots?.forEach(({ path, location }) => {
        if (stats.recoveryPaths?.[path] === location) return;
        process.stdout.write(`Snapshot: ${JSON.stringify(path)} → ${JSON.stringify(location)}\n`);
      });
      stats.unresolved?.forEach((path) => {
        const recovery = stats.recoveryPaths?.[path];
        const location = recovery ? ` → ${JSON.stringify(recovery)}` : '';
        process.stdout.write(`Review: ${JSON.stringify(path)}${location}\n`);
      });
    }
    return { success: stats.errors === 0 };
  }
);

registerCommand(CliCommand.ValidateConfig, async (): Promise<CommandResult> => {
  await validateConfig();
  return { success: true };
});

export async function handleCommand(
  command: CliCommand,
  config: OrgNotePublishedConfig | null,
  _path: string,
  reviewDeletions = false
): Promise<CommandResult> {
  const commandExecutor = commands[command];
  if (!commandExecutor) {
    throw command
      ? `Command ${command} is not supported`
      : 'No command provided, use --help option to check available commands';
  }

  if (command === CliCommand.ValidateConfig) {
    return await commandExecutor(config, reviewDeletions);
  }

  if (!config) {
    throw new Error('Config is required for this command');
  }

  return withSyncLock(config.rootFolder, async () => {
    assertProfileNotForgotten(config);
    await backupDirectory(
      config.rootFolder,
      config.backupDir,
      config.backupCount
    );
    return commandExecutor(config, reviewDeletions);
  });
}
