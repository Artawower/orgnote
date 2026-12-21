import { createHash } from 'node:crypto';
import { realpathSync, statSync } from 'node:fs';
import type { OrgNotePublishedConfig } from '../config.js';
import { join } from 'path';
import os from 'os';

const CONFIG_DIR = join('.config', 'orgnote');

export const getConfigDir = (): string => join(os.homedir(), CONFIG_DIR);

type SyncProfile = Pick<
  OrgNotePublishedConfig,
  'name' | 'remoteAddress' | 'rootFolder' | 'token'
>;

export const getSyncBinding = (config: SyncProfile): string => {
  const root = realpathSync.native(config.rootFolder);
  const { dev, ino } = statSync(root);
  const server = new URL(config.remoteAddress).href.replace(/\/+$/, '');
  // Profiles have no server-issued account ID. Token rotation must start fresh too.
  const identity = [server, config.name, config.token, root, dev, ino];
  return `v2-${createHash('sha256').update(JSON.stringify(identity)).digest('hex')}`;
};

export const getStorePath = (accountName: string): string =>
  join(getConfigDir(), 'store', `${accountName}.json`);

export const getBaseContentDir = (accountName: string): string =>
  join(getConfigDir(), 'base-content', accountName);

export const getDefaultConfigPath = (): string =>
  join(getConfigDir(), 'config.toml');
