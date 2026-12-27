import { chmodSync, existsSync, mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import os from 'node:os';
import { test, expect, vi } from 'vitest';
import { createSyncState } from '../adapters/sync-state.js';
import { conflictDirectory } from '../adapters/conflict-store.js';
import { getBaseContentDir, getConfigDir, getStorePath, getSyncBinding } from '../tools/paths.js';
import {
  ForgetBlockedError,
  ProfileChangedError,
  ProfileForgottenError,
  getProfileStatus,
  ProfileStatusUnknownError,
  assertProfileNotForgotten,
  forgetProfile,
  isProfileForgotten,
} from './forget.js';

const http = vi.hoisted(() => ({ get: vi.fn(), delete: vi.fn() }));
vi.mock('./sdk.js', () => ({ getApi: () => ({ http, sync: {} }) }));

const setup = (onTestFinished: (fn: () => void) => void) => {
  const home = mkdtempSync(join(os.tmpdir(), 'forget-'));
  onTestFinished(() => {
    vi.restoreAllMocks();
    http.get.mockReset();
    http.delete.mockReset();
    rmSync(home, { recursive: true, force: true });
  });
  vi.spyOn(os, 'homedir').mockReturnValue(home);
  const rootFolder = join(home, 'notes');
  mkdirSync(rootFolder);
  writeFileSync(join(rootFolder, 'note.org'), 'kept');
  const config = {
    name: 'fixture',
    rootFolder,
    remoteAddress: pathToFileURL(home).href,
    token: 'cli-token',
    debug: false,
    ignorePatterns: [],
    logPath: '',
    backupCount: 0,
    backupDir: '',
  };
  const binding = getSyncBinding(config);
  mkdirSync(getBaseContentDir(binding), { recursive: true });
  mkdirSync(conflictDirectory(binding), { recursive: true });
  return { config, binding, rootFolder };
};

const tokensListed = () => {
  http.get.mockResolvedValue({ data: { data: [{ id: 'x', token: 'other' }, { id: 't1', token: 'cli-token' }] } });
  http.delete.mockResolvedValue({});
};

const synced = { mtime: 1, size: 1, status: 'synced' } as const;

const pinConflict = (binding: string, status: string) => {
  const folder = join(conflictDirectory(binding), 'a'.repeat(64));
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, 'manifest.json'), JSON.stringify({ status }));
};

test('forgetProfile removes all state for the profile, keeps the vault and revokes the token', async ({
  onTestFinished,
}) => {
  const { config, binding, rootFolder } = setup(onTestFinished);
  await createSyncState(binding).setFile('/note.org', synced);
  writeFileSync(`${getStorePath(binding)}.journal`, '');
  pinConflict(binding, 'resolved');
  const otherProfile = getStorePath('other-binding');
  writeFileSync(otherProfile, '{}');
  tokensListed();

  const result = await forgetProfile(config);

  expect(result).toMatchObject({ status: 'forgotten', scope: 'current-binding', unsynced: 0, unknown: false });
  expect(http.delete).toHaveBeenCalledWith('/auth/token/t1');
  [getStorePath(binding), `${getStorePath(binding)}.journal`, getBaseContentDir(binding), conflictDirectory(binding)].forEach(
    (path) => expect(existsSync(path)).toBe(false),
  );
  expect(existsSync(join(rootFolder, 'note.org'))).toBe(true);
  expect(existsSync(otherProfile)).toBe(true);
  expect(isProfileForgotten(config)).toBe(true);
});

test('forgetProfile refuses while unsynced, pending or held work exists unless told to discard it', async ({
  onTestFinished,
}) => {
  const { config, binding } = setup(onTestFinished);
  const state = createSyncState(binding);
  await state.setFile('/dirty.org', { ...synced, status: 'dirty' });
  await state.setFile('/pending.org', { ...synced, attemptedHash: 'h' });
  await state.setFile('/held.org', { ...synced, deletionHeld: true });

  const blocked = await forgetProfile(config).catch((error) => error);
  expect(blocked).toBeInstanceOf(ForgetBlockedError);
  expect(blocked.summary).toEqual({ unsynced: 2, conflicts: 0, held: 1, unknown: false });
  expect(existsSync(getStorePath(binding))).toBe(true);
  expect(isProfileForgotten(config)).toBe(false);

  tokensListed();
  expect(await forgetProfile(config, { discardUnsynced: true })).toMatchObject({ status: 'forgotten' });
  expect(existsSync(getStorePath(binding))).toBe(false);
});

test('forgetProfile counts a conflict pinned before the state recorded it', async ({ onTestFinished }) => {
  const { config, binding } = setup(onTestFinished);
  await createSyncState(binding).setFile('/note.org', synced);
  pinConflict(binding, 'open');

  const blocked = await forgetProfile(config).catch((error) => error);
  expect(blocked.summary).toMatchObject({ conflicts: 1 });
  expect(existsSync(conflictDirectory(binding))).toBe(true);
});

test('forgetProfile treats quarantined or half-written local data as unknown work', async ({ onTestFinished }) => {
  const { config, binding } = setup(onTestFinished);
  await createSyncState(binding).setFile('/note.org', synced);
  writeFileSync(`${getStorePath(binding)}.corrupt-1-1`, 'garbage');
  mkdirSync(join(conflictDirectory(binding), '.pin-staging'));

  const blocked = await forgetProfile(config).catch((error) => error);
  expect(blocked).toBeInstanceOf(ForgetBlockedError);
  expect(blocked.summary.unknown).toBe(true);
});

test('forgetProfile keeps the profile disabled offline and retries revocation on the next run', async ({
  onTestFinished,
}) => {
  const { config, binding } = setup(onTestFinished);
  await createSyncState(binding).setFile('/note.org', synced);
  http.get.mockRejectedValue(new Error('offline'));

  expect(await forgetProfile(config)).toMatchObject({ status: 'revocation-pending' });
  expect(isProfileForgotten(config)).toBe(true);
  expect(existsSync(getStorePath(binding))).toBe(false);

  tokensListed();
  expect(await forgetProfile(config)).toMatchObject({ status: 'forgotten' });
  expect(http.delete).toHaveBeenCalledWith('/auth/token/t1');
});

test('forgetProfile finishes after a crash mid-removal without asking again', async ({ onTestFinished }) => {
  const { config, binding } = setup(onTestFinished);
  await createSyncState(binding).setFile('/dirty.org', { ...synced, status: 'dirty' });
  http.get.mockRejectedValue(new Error('offline'));
  await forgetProfile(config, { discardUnsynced: true });
  writeFileSync(getStorePath(binding), '{}');
  mkdirSync(getBaseContentDir(binding), { recursive: true });

  tokensListed();
  expect(await forgetProfile(config)).toMatchObject({ status: 'forgotten' });
  expect(existsSync(getStorePath(binding))).toBe(false);
  expect(existsSync(getBaseContentDir(binding))).toBe(false);
});

test('forgetProfile reports a token the server does not list as not revoked', async ({ onTestFinished }) => {
  const { config } = setup(onTestFinished);
  http.get.mockResolvedValue({ data: { data: [{ id: 'x', token: 'other' }] } });
  expect(await forgetProfile(config)).toMatchObject({ status: 'revocation-pending' });
  expect(http.delete).not.toHaveBeenCalled();
});

test('forgetProfile treats an unrecognised manifest status or a leftover temp snapshot as unknown', async ({
  onTestFinished,
}) => {
  const { config, binding } = setup(onTestFinished);
  await createSyncState(binding).setFile('/note.org', synced);
  pinConflict(binding, 'incomplete');
  expect((await forgetProfile(config).catch((error) => error)).summary.unknown).toBe(true);

  rmSync(conflictDirectory(binding), { recursive: true });
  writeFileSync(`${getStorePath(binding)}.tmp-1-1`, '{}');
  expect((await forgetProfile(config).catch((error) => error)).summary.unknown).toBe(true);
  expect(existsSync(`${getStorePath(binding)}.tmp-1-1`)).toBe(true);
});

test('assertProfileNotForgotten refuses commands once forget has started', async ({ onTestFinished }) => {
  const { config } = setup(onTestFinished);
  expect(() => assertProfileNotForgotten(config)).not.toThrow();
  http.get.mockRejectedValue(new Error('offline'));
  await forgetProfile(config);
  expect(() => assertProfileNotForgotten(config)).toThrow(ProfileForgottenError);
});

const markerFile = (binding: string) => join(getConfigDir(), 'forgotten', `${binding}.json`);

test('forgetProfile does not trust an invalid marker to skip the unsynced-work check', async ({ onTestFinished }) => {
  const { config, binding } = setup(onTestFinished);
  await createSyncState(binding).setFile('/dirty.org', { ...synced, status: 'dirty' });
  mkdirSync(join(getConfigDir(), 'forgotten'), { recursive: true });
  writeFileSync(markerFile(binding), '{"tokenRevoked":"yes"}');
  expect(() => assertProfileNotForgotten(config)).toThrow(ProfileForgottenError);
  await expect(forgetProfile(config)).rejects.toBeInstanceOf(ForgetBlockedError);
  expect(existsSync(getStorePath(binding))).toBe(true);
});

test('isProfileForgotten reports an inaccessible marker as unknown, never as permission to sync', async ({
  onTestFinished,
}) => {
  const { config } = setup(onTestFinished);
  const dir = join(getConfigDir(), 'forgotten');
  mkdirSync(dir, { recursive: true });
  chmodSync(dir, 0o000);
  onTestFinished(() => chmodSync(dir, 0o700));
  expect(() => isProfileForgotten(config)).toThrow(ProfileStatusUnknownError);
  expect(() => assertProfileNotForgotten(config)).toThrow(ProfileStatusUnknownError);
});

test('isProfileForgotten never reports a forgotten profile as active while its vault is unplugged', async ({
  onTestFinished,
}) => {
  const { config, rootFolder } = setup(onTestFinished);
  http.get.mockRejectedValue(new Error('offline'));
  await forgetProfile(config);
  expect(isProfileForgotten(config)).toBe(true);

  renameSync(rootFolder, `${rootFolder}-unplugged`);
  expect(() => isProfileForgotten(config)).toThrow(ProfileStatusUnknownError);

  renameSync(`${rootFolder}-unplugged`, rootFolder);
  expect(isProfileForgotten(config)).toBe(true);
});

test('forgetProfile with a review id removes nothing once the profile changed under the same name', async ({
  onTestFinished,
}) => {
  const { config, binding } = setup(onTestFinished);
  await createSyncState(binding).setFile('/dirty.org', { ...synced, status: 'dirty' });
  const { review } = getProfileStatus(config);
  const rotated = { ...config, token: 'rotated-token' };

  await expect(
    forgetProfile(rotated, { discardUnsynced: true, expectedReview: review }),
  ).rejects.toBeInstanceOf(ProfileChangedError);

  expect(existsSync(getStorePath(binding))).toBe(true);
  expect(http.get).not.toHaveBeenCalled();
  expect(isProfileForgotten(rotated)).toBe(false);
  expect(await forgetProfile(config, { discardUnsynced: true, expectedReview: review })).toMatchObject({
    status: expect.stringMatching(/forgotten|revocation-pending/),
  });
});

test('getProfileStatus gives an opaque review id: it never contains the token or the vault path', ({
  onTestFinished,
}) => {
  const { config, rootFolder } = setup(onTestFinished);
  const { review } = getProfileStatus(config);
  expect(review).toMatch(/^[0-9a-f]{32}$/);
  expect(review).not.toContain(config.token);
  expect(review).not.toContain(rootFolder);
  expect(getProfileStatus({ ...config, token: 'other' }).review).not.toBe(review);
});

test('forgetProfile resolves the vault once, so a retargeted link never redirects the removal', async ({
  onTestFinished,
}) => {
  const { config, rootFolder } = setup(onTestFinished);
  const vaultB = `${rootFolder}-b`;
  const link = `${rootFolder}-link`;
  mkdirSync(vaultB);
  symlinkSync(rootFolder, link);
  const linked = { ...config, rootFolder: link };
  const bindingA = getSyncBinding(linked);
  const retarget = (target: string) => {
    unlinkSync(link);
    symlinkSync(target, link);
  };
  retarget(vaultB);
  const bindingB = getSyncBinding(linked);
  retarget(rootFolder);
  await createSyncState(bindingA).setFile('/a.org', { ...synced, status: 'dirty' });
  await createSyncState(bindingB).setFile('/b.org', { ...synced, status: 'dirty' });
  const { review } = getProfileStatus(linked);
  const resolve = realpathSync.native;
  vi.spyOn(realpathSync, 'native').mockImplementation((path, options) => {
    const resolved = resolve(path, options);
    if (path === link) retarget(vaultB);
    return resolved;
  });

  await forgetProfile(linked, { discardUnsynced: true, expectedReview: review });

  expect(existsSync(getStorePath(bindingA))).toBe(false);
  expect(existsSync(getStorePath(bindingB))).toBe(true);
});

const pinConflictAs = (binding: string, id: string) => {
  const folder = join(conflictDirectory(binding), id);
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, 'manifest.json'), JSON.stringify({ status: 'open' }));
  return folder;
};

test('forgetProfile discards only the work the user reviewed; a newly pinned conflict blocks again', async ({
  onTestFinished,
}) => {
  const { config, binding } = setup(onTestFinished);
  const reviewed = pinConflictAs(binding, 'a'.repeat(64));
  const blocked = await forgetProfile(config).catch((error) => error);
  expect(blocked).toBeInstanceOf(ForgetBlockedError);
  const added = pinConflictAs(binding, 'b'.repeat(64));

  const again = await forgetProfile(config, { discardUnsynced: true, expectedDiscard: blocked.discard }).catch(
    (error) => error,
  );

  expect(again).toBeInstanceOf(ForgetBlockedError);
  expect(again.discard).not.toBe(blocked.discard);
  expect(existsSync(reviewed) && existsSync(added)).toBe(true);
  expect(isProfileForgotten(config)).toBe(false);
  tokensListed();
  expect(await forgetProfile(config, { discardUnsynced: true, expectedDiscard: again.discard })).toMatchObject({
    status: 'forgotten',
    conflicts: 2,
  });
});

test('forgetProfile treats a replaced conflict as new work even when the count is unchanged', async ({
  onTestFinished,
}) => {
  const { config, binding } = setup(onTestFinished);
  const first = pinConflictAs(binding, 'a'.repeat(64));
  const blocked = await forgetProfile(config).catch((error) => error);
  rmSync(first, { recursive: true });
  const other = pinConflictAs(binding, 'c'.repeat(64));

  const again = await forgetProfile(config, { discardUnsynced: true, expectedDiscard: blocked.discard }).catch(
    (error) => error,
  );

  expect(again).toBeInstanceOf(ForgetBlockedError);
  expect(again.summary.conflicts).toBe(blocked.summary.conflicts);
  expect(existsSync(other)).toBe(true);
});

test('forgetProfile treats a changed unsynced edit as new work', async ({ onTestFinished }) => {
  const { config, binding } = setup(onTestFinished);
  const state = createSyncState(binding);
  await state.setFile('/dirty.org', { ...synced, status: 'dirty' });
  const blocked = await forgetProfile(config).catch((error) => error);
  await createSyncState(binding).setFile('/dirty.org', { ...synced, status: 'dirty', mtime: 2, size: 9 });

  const again = await forgetProfile(config, { discardUnsynced: true, expectedDiscard: blocked.discard }).catch(
    (error) => error,
  );

  expect(again).toBeInstanceOf(ForgetBlockedError);
  expect(existsSync(getStorePath(binding))).toBe(true);
});

test('forgetProfile treats another staging folder as new work even while the profile was already unknown', async ({
  onTestFinished,
}) => {
  const { config, binding } = setup(onTestFinished);
  const stage = (name: string) => {
    const folder = join(conflictDirectory(binding), name);
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, 'remote.bin'), 'interrupted publish');
    return folder;
  };
  const reviewed = stage('.pin-aaaaaa');
  const blocked = await forgetProfile(config).catch((error) => error);
  expect(blocked.summary.unknown).toBe(true);
  const added = stage('.pin-bbbbbb');

  const again = await forgetProfile(config, { discardUnsynced: true, expectedDiscard: blocked.discard }).catch(
    (error) => error,
  );

  expect(again).toBeInstanceOf(ForgetBlockedError);
  expect(existsSync(reviewed) && existsSync(added)).toBe(true);
});

test('forgetProfile treats a replaced unreadable recovery folder as new work', async ({ onTestFinished }) => {
  const { config, binding } = setup(onTestFinished);
  const unreadable = (name: string) => {
    const folder = join(conflictDirectory(binding), name);
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, 'manifest.json'), '{not json');
    return folder;
  };
  const first = unreadable('d'.repeat(64));
  const blocked = await forgetProfile(config).catch((error) => error);
  rmSync(first, { recursive: true });
  const other = unreadable('e'.repeat(64));

  const again = await forgetProfile(config, { discardUnsynced: true, expectedDiscard: blocked.discard }).catch(
    (error) => error,
  );

  expect(again).toBeInstanceOf(ForgetBlockedError);
  expect(again.summary.unknown).toBe(true);
  expect(existsSync(other)).toBe(true);
});
