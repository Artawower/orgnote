import { Command } from '@commander-js/extra-typings';
import { version } from '../package.json';
import { CliCommand } from './commands/command-handlers';

export interface CliArguments {
  debug?: boolean;
  rootFolder?: string;
  force?: boolean;
  reviewDeletions?: boolean;
  account?: string;
  action?: string;
  id?: string | undefined;
  choice?: string;
  token?: string;
  draft?: string;
  discardUnsynced?: boolean;
  check?: boolean;
  review?: string;
  discardReview?: string;
}

const commandDescriptionMan: { [key in CliCommand]: string } = {
  [CliCommand.Sync]: 'Synchronize files with remote server',
  [CliCommand.ValidateConfig]: 'Validate configuration file',
};

export function run(
  fn: (command: string, args: CliArguments) => Promise<void>
): Command {
  const program = new Command();
  program
    .name('orgnote-cli')
    .description('CLI tool for synchronizing files with OrgNote server')
    .version(version);

  program.command('conflicts <action> [id]')
    .description('list, inspect <id>, or resolve <id> with a reviewed token (JSON)')
    .option('-a, --account <string>', 'Account name from config file')
    .option('-r, --rootFolder <string>', 'Root folder for files')
    .option('--choice <choice>', 'local, remote, both, or manual')
    .option('--draft <path>', 'Manual resolution file')
    .option('--token <token>', 'Token from inspect')
    .action(async (action, id, args) => fn('conflicts', { ...args, action, id }));

  program.command('forget')
    .description('Remove this profile\'s sync state, conflict copies and merge bases, and revoke its API token (JSON). The vault is not touched.')
    .option('-a, --account <string>', 'Account name from config file')
    .option('-r, --rootFolder <string>', 'Root folder for files')
    .option('--discard-unsynced', 'Forget even when unsynced edits, conflicts or held deletions exist')
    .option('--discard-review <id>', 'With --discard-unsynced: discard only the work a blocked reply reported; any other work blocks again')
    .option('--review <id>', 'Refuse unless the profile is still the one --check reported, so a changed profile is never removed')
    .option('--check', 'Only report whether this profile was forgotten; exit 3 if so or if that cannot be ruled out. Offline.')
    .action(async (args) => fn('forget', args));

  Object.entries(commandDescriptionMan).forEach(([command, description]) => {
    const subcommand = program
      .command(command)
      .option('-d, --debug', 'Debug mode for more logs')
      .option('-r, --rootFolder <string>', 'Root folder for files')
      .option('-f, --force', 'Disabled: unsafe cache reset')
      .option('-a, --account <string>', 'Account name from config file')
      .description(description)
      .action(async (args) => await fn(command, args as CliArguments));
    if (command === CliCommand.Sync)
      subcommand.option('--review-deletions', 'Review held deletions interactively');
  });

  program.showHelpAfterError();
  program.parse(process.argv);
  return program;
}
