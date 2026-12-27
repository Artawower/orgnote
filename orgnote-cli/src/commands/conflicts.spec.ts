import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import os from 'node:os';
import { conflictId, hashContent, SyncReplanError } from 'orgnote-api';
import { test, expect, vi } from 'vitest';
import { initDependencies } from './sync.js';
import { runConflictCommand } from './conflicts.js';

const get = vi.hoisted(() => vi.fn());
vi.mock('./sdk.js', () => ({ getApi: () => ({ http: { get }, sync: {} }) }));

const fixture = async (home: string) => {
  const rootFolder = join(home, 'notes');
  mkdirSync(rootFolder);
  vi.spyOn(os, 'homedir').mockReturnValue(home);
  const config = {
    name: 'fixture',
    rootFolder,
    remoteAddress: pathToFileURL(home).href,
    token: 'fake',
    debug: false,
    ignorePatterns: [],
    logPath: '',
    backupCount: 0,
    backupDir: '',
  };
  const { conflicts } = initDependencies(config);
  const local = Buffer.from('local'),
    remote = Buffer.from('other');
  const file = join(rootFolder, 'x.org');
  writeFileSync(file, local);
  const entry = {
    binding: conflicts.binding,
    path: '/x.org',
    reason: 'edit-edit',
    status: 'open',
    remoteVersion: 2,
    local: { hash: await hashContent(local) },
    remote: { hash: await hashContent(remote) },
  } as const;
  const id = await conflictId(entry);
  await conflicts.pin({ manifest: { ...entry, id }, local, remote });
  get.mockResolvedValue({
    status: 200,
    data: remote,
    headers: { 'x-file-version': 2, 'x-content-hash': entry.remote.hash },
  });
  return { config, id, file, local, remote };
};

test('runConflictCommand reopens the profile, refuses stale tokens and applies the reviewed version', async ({
  onTestFinished,
}) => {
  const home = mkdtempSync(join(os.tmpdir(), 'conflicts-'));
  onTestFinished(() => {
    vi.restoreAllMocks();
    rmSync(home, { recursive: true, force: true });
  });
  const { config, id, file, local, remote } = await fixture(home);
  expect(await runConflictCommand(config, { action: 'list' })).toMatchObject([
    { id },
  ]);
  const review = await runConflictCommand(config, { action: 'inspect', id });
  if (!('token' in review)) throw new Error('missing review');
  expect(review.remote).toBe(remote.toString('base64'));
  const args = { action: 'resolve', choice: 'remote', token: review.token, id };
  writeFileSync(file, 'newer');
  await expect(runConflictCommand(config, args)).rejects.toThrow(
    SyncReplanError
  );
  expect(readFileSync(file, 'utf8')).toBe('newer');
  writeFileSync(file, local);
  expect(await runConflictCommand(config, args)).toEqual({ status: 'synced' });
  expect(readFileSync(file, 'utf8')).toBe('other');
  expect(await runConflictCommand(config, { action: 'list' })).toEqual([]);
});

test('runConflictCommand prints only the review fields and rejects unknown actions', async ({
  onTestFinished,
}) => {
  const home = mkdtempSync(join(os.tmpdir(), 'conflicts-'));
  onTestFinished(() => {
    vi.restoreAllMocks();
    rmSync(home, { recursive: true, force: true });
  });
  const { config, id, local, remote } = await fixture(home);
  const review = await runConflictCommand(config, { action: 'inspect', id });
  expect(Object.keys(review).sort()).toEqual(
    ['both', 'decided', 'id', 'local', 'offline', 'path', 'remote', 'replica', 'status', 'text', 'token'].sort()
  );
  expect(review).toMatchObject({
    id,
    path: '/x.org',
    status: 'needs-review',
    local: local.toString('base64'),
    remote: remote.toString('base64'),
  });
  for (const action of ['toString', 'delete', undefined])
    await expect(runConflictCommand(config, { action })).rejects.toThrow(SyncReplanError);
  await expect(runConflictCommand(config, { action: 'inspect' })).rejects.toThrow(SyncReplanError);
});
