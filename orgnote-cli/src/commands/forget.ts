import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { hasConflict, type SyncedFile } from 'orgnote-api';
import { isPresent, to } from 'orgnote-api/utils';
import type { OrgNotePublishedConfig } from '../config.js';
import { conflictDirectory } from '../adapters/conflict-store.js';
import { createSyncState } from '../adapters/sync-state.js';
import { getBaseContentDir, getConfigDir, getStorePath, getSyncBinding } from '../tools/paths.js';
import { getApi } from './sdk.js';
import { flushParentDirectory } from '../store/store.js';

export class ForgetBlockedError extends Error {
  constructor(
    readonly summary: ForgetSummary,
    readonly discard: string,
  ) {
    super('Unsynced work would be lost. Sync first, or rerun with --discard-unsynced.');
    this.name = 'ForgetBlockedError';
  }
}

export class ProfileForgottenError extends Error {
  constructor() {
    super('This profile was removed from this device. Run forget to finish, or set a new token in config.toml.');
    this.name = 'ProfileForgottenError';
  }
}

export class ProfileStatusUnknownError extends Error {
  constructor() {
    super('Could not check whether this profile was removed from this device. Make the vault and config directory reachable, then retry.');
    this.name = 'ProfileStatusUnknownError';
  }
}

export class ProfileChangedError extends Error {
  constructor() {
    super('This profile changed since it was reviewed. Nothing was removed; review it again.');
    this.name = 'ProfileChangedError';
  }
}

export interface ForgetSummary {
  unsynced: number;
  conflicts: number;
  held: number;
  unknown: boolean;
}

export interface ForgetResult extends ForgetSummary {
  status: 'forgotten' | 'revocation-pending';
  scope: 'current-binding';
}

interface ForgetMarker {
  tokenRevoked: boolean;
}

const markerPath = (binding: string) => join(getConfigDir(), 'forgotten', `${binding}.json`);

const isMissing = (error: unknown): boolean => (error as NodeJS.ErrnoException)?.code === 'ENOENT';

const digest = (...parts: string[]): string =>
  createHash('sha256').update(parts.join('\0')).digest('hex').slice(0, 32);

const reviewIdFor = (binding: string): string => digest('forget-review', binding);

const isForgottenBinding = (binding: string): boolean => {
  const stat = to(() => statSync(markerPath(binding)))();
  if (stat.isOk()) return true;
  if (isMissing(stat.error)) return false;
  throw new ProfileStatusUnknownError();
};

export interface ProfileStatus {
  forgotten: boolean;
  review: string;
}

export const getProfileStatus = (config: OrgNotePublishedConfig): ProfileStatus => {
  const binding = to(() => getSyncBinding(config))();
  if (binding.isErr()) throw new ProfileStatusUnknownError();
  return { forgotten: isForgottenBinding(binding.value), review: reviewIdFor(binding.value) };
};

export const isProfileForgotten = (config: OrgNotePublishedConfig): boolean =>
  getProfileStatus(config).forgotten;

export const assertProfileNotForgotten = (config: OrgNotePublishedConfig): void => {
  if (isProfileForgotten(config)) throw new ProfileForgottenError();
};

const isForgetMarker = (value: unknown): value is ForgetMarker =>
  typeof value === 'object' && value !== null && typeof (value as ForgetMarker).tokenRevoked === 'boolean';

const readMarker = (binding: string): ForgetMarker | undefined => {
  const read = to(() => JSON.parse(readFileSync(markerPath(binding), 'utf8')) as unknown)();
  return read.isOk() && isForgetMarker(read.value) ? read.value : undefined;
};

const writeMarker = (binding: string, marker: ForgetMarker): void => {
  mkdirSync(dirname(markerPath(binding)), { recursive: true, mode: 0o700 });
  writeFileSync(markerPath(binding), JSON.stringify(marker), { mode: 0o600, flush: true });
  flushParentDirectory(markerPath(binding));
};

const isUnsent = (file: SyncedFile) =>
  !hasConflict(file) && (file.status !== 'synced' || Boolean(file.attemptedHash));

const storeSiblings = (binding: string): string[] => {
  const store = getStorePath(binding);
  const dir = dirname(store);
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((file) => file.startsWith(`${basename(store)}.`))
    .map((file) => join(dir, file));
};

interface ConflictScan {
  open: string[];
  unknown: string[];
}

const KNOWN_STATUSES = new Set(['open', 'resolved']);

const readManifestStatus = (folder: string): string | undefined => {
  const read = to(() => JSON.parse(readFileSync(join(folder, 'manifest.json'), 'utf8')).status)();
  return read.isOk() && KNOWN_STATUSES.has(read.value) ? read.value : undefined;
};

const scanConflicts = (binding: string): ConflictScan => {
  const dir = conflictDirectory(binding);
  if (!existsSync(dir)) return { open: [], unknown: [] };
  const entries = readdirSync(dir);
  const folders = entries.filter((name) => !name.startsWith('.'));
  const statuses = folders.map((name) => readManifestStatus(join(dir, name)));
  return {
    open: folders.filter((_, index) => statuses[index] === 'open'),
    unknown: [
      ...entries.filter((name) => name.startsWith('.')),
      ...folders.filter((_, index) => !isPresent(statuses[index])),
    ],
  };
};

interface WorkScan {
  summary: ForgetSummary;
  items: string[];
}

const describeFile = ([path, file]: [string, SyncedFile]): string =>
  JSON.stringify([path, file.status, file.attemptedHash, file.conflictPath, file.deletionHeld, file.mtime, file.size]);

const isAtRisk = (file: SyncedFile) => isUnsent(file) || hasConflict(file) || Boolean(file.deletionHeld);

const scanWork = async (binding: string): Promise<WorkScan> => {
  const state = await to(async () => (await createSyncState(binding).get()).files)();
  const entries = state.isOk() ? Object.entries(state.value) : [];
  const files = entries.map(([, file]) => file);
  const conflicts = scanConflicts(binding);
  const siblings = storeSiblings(binding).map((file) => basename(file));
  const quarantined = siblings.some((file) => !file.endsWith('.journal'));
  const summary = {
    unsynced: files.filter(isUnsent).length,
    conflicts: Math.max(files.filter(hasConflict).length, conflicts.open.length),
    held: files.filter((file) => file.deletionHeld).length,
    unknown: state.isErr() || conflicts.unknown.length > 0 || quarantined,
  };
  const items = [
    ...entries.filter(([, file]) => isAtRisk(file)).map(describeFile),
    ...conflicts.open.map((folder) => `conflict:${folder}`),
    ...conflicts.unknown.map((entry) => `unknown-conflict:${entry}`),
    ...siblings.map((file) => `sibling:${file}`),
    `unknown:${summary.unknown}`,
  ];
  return { summary, items: items.sort() };
};

const hasRisk = (summary: ForgetSummary) =>
  summary.unknown || summary.unsynced + summary.conflicts + summary.held > 0;

const stateFiles = (binding: string): string[] => [
  getStorePath(binding),
  ...storeSiblings(binding),
  getBaseContentDir(binding),
  conflictDirectory(binding),
];

interface ApiToken {
  id?: string;
  token?: string;
}

const revokeToken = async (config: OrgNotePublishedConfig): Promise<boolean> => {
  const { http } = getApi(config);
  const result = await to(async () => {
    const tokens: ApiToken[] = (await http.get('/auth/api-tokens')).data?.data ?? [];
    const own = tokens.find((token) => token.token === config.token);
    if (!own?.id) return false;
    await http.delete(`/auth/token/${own.id}`);
    return true;
  })();
  return result.isOk() && result.value;
};

export interface ForgetOptions {
  discardUnsynced?: boolean;
  expectedReview?: string;
  expectedDiscard?: string;
}

const mayDiscard = (discard: string, { discardUnsynced, expectedDiscard }: ForgetOptions): boolean =>
  Boolean(discardUnsynced) && (!isPresent(expectedDiscard) || expectedDiscard === discard);

// The marker is written before any removal, so a crash mid-forget only needs a rerun.
export const forgetProfile = async (
  config: OrgNotePublishedConfig,
  options: ForgetOptions = {},
): Promise<ForgetResult> => {
  const binding = getSyncBinding(config);
  if (isPresent(options.expectedReview) && reviewIdFor(binding) !== options.expectedReview) {
    throw new ProfileChangedError();
  }
  const marker = readMarker(binding);
  const { summary, items } = await scanWork(binding);
  const discard = digest('forget-discard', binding, ...items);
  if (!marker && hasRisk(summary) && !mayDiscard(discard, options)) {
    throw new ForgetBlockedError(summary, discard);
  }
  if (!marker) writeMarker(binding, { tokenRevoked: false });
  stateFiles(binding).forEach((path) => rmSync(path, { recursive: true, force: true }));
  const tokenRevoked = marker?.tokenRevoked || (await revokeToken(config));
  writeMarker(binding, { tokenRevoked });
  return {
    status: tokenRevoked ? 'forgotten' : 'revocation-pending',
    scope: 'current-binding',
    ...summary,
  };
};
