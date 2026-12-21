import { mkdirSync, mkdtempSync, rmSync, symlinkSync } from 'node:fs';
import os from 'os';
import { join } from 'node:path';
import { expect, test, vi } from 'vitest';
import { createSyncState } from '../adapters/sync-state.js';
import { createFileBaseContentStore } from '../adapters/base-content-store.js';
import { getSyncBinding } from './paths.js';

test('getSyncBinding isolates deletion evidence and bases by profile and canonical vault', async ({
  onTestFinished,
}) => {
  const home = mkdtempSync(join(os.tmpdir(), 'orgnote-binding-'));
  vi.spyOn(os, 'homedir').mockReturnValue(home);
  onTestFinished(() => {
    vi.restoreAllMocks();
    rmSync(home, { recursive: true, force: true });
  });
  const rootFolder = join(home, 'notes');
  const other = join(home, 'other');
  mkdirSync(rootFolder);
  mkdirSync(other);
  symlinkSync(rootFolder, join(home, 'alias'));
  const profile = {
    name: '../fake',
    token: 'fake-token',
    rootFolder,
    remoteAddress: 'http://localhost:8080',
  };
  const binding = getSyncBinding(profile);
  expect(binding).toMatch(/^v2-[a-f0-9]{64}$/);
  expect(getSyncBinding({ ...profile, rootFolder: join(home, 'alias') })).toBe(
    binding
  );
  const path = '/note.org';
  await createSyncState(binding).setFile(path, {
    status: 'synced',
    version: 2,
    mtime: 1,
    size: 1,
  });
  await createFileBaseContentStore(binding).set(path, {
    path,
    version: 2,
    updatedAt: 'now',
    content: new Uint8Array([1]),
    contentHash: 'fake',
  });
  for (const override of [
    { name: 'other' },
    { rootFolder: other },
    { remoteAddress: 'http://localhost:8081' },
    { token: 'other' },
  ]) {
    const newBinding = getSyncBinding({ ...profile, ...override });
    expect(await createSyncState(newBinding).getFile(path)).toBeNull();
    expect(await createFileBaseContentStore(newBinding).get(path)).toBeNull();
  }
});
