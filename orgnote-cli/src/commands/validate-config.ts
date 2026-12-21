import { validateConfigFile } from '../config.js';
import { getLogger } from '../logger.js';

export async function validateConfig(): Promise<void> {
  const result = validateConfigFile();
  const logger = getLogger();
  if (result.valid) {
    logger.info('Config is valid. Accounts: %d', result.accounts.length);
    return;
  }
  logger.error('Config is invalid');
  result.errors.forEach((error) => logger.error(error));
  process.exitCode = 1;
}
