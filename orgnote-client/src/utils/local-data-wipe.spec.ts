import 'fake-indexeddb/auto';
import Dexie from 'dexie';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import {
  LOCAL_DATA_WIPE_BARRIER,
  LOCAL_DATA_WIPE_PREPARE,
  LocalDataWipeBlockedError,
  LocalDataWipeBusyError,
  LocalDataWipeUnsupportedError,
  PREPARATION_TTL_MS,
  cancelLocalDataWipe,
  clearStalePreparation,
  commitLocalDataWipe,
  completeLocalDataWipe,
  isLocalDataWipePending,
  isSyncFrozen,
  prepareLocalDataWipe,
  reloadOnLocalDataWipe,
} from './local-data-wipe';

vi.mock('src/infrastructure/file-systems/simple-fs', () => ({ SIMPLE_FS_NAME: 'simple-fs' }));
vi.mock('src/plugins/saf.plugin', () => ({ getAndroidSaf: vi.fn() }));
vi.mock('src/utils/platform-specific', () => ({
  androidOnly: () => async () => undefined,
  clientOnly: (fn: unknown) => fn,
}));

const openDatabase = async (name: string) => {
  const db = new Dexie(name);
  db.version(1).stores({ notes: 'path' });
  await db.open();
  await db.table('notes').put({ path: '/secret.org', content: 'private' });
  return db;
};

const seedDatabase = async (name: string) => (await openDatabase(name)).close();

const holdOpenIgnoringVersionChange = (name: string): Promise<IDBDatabase> =>
  new Promise((resolve, reject) => {
    const request = indexedDB.open(name);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });

const exists = async (name: string) =>
  (await indexedDB.databases()).some((db) => db.name === name);

const createFakeWebLocks = () => {
  let tail: Promise<unknown> = Promise.resolve();
  let held: Promise<void> | undefined;
  const granted: string[] = [];
  return {
    granted,
    delayNextGrant: () => {
      let release = () => undefined as void;
      held = new Promise<void>((resolve) => (release = resolve));
      return release;
    },
    request: (name: string, run: () => Promise<unknown>) => {
      const gate = held;
      held = undefined;
      const result = tail.then(async () => {
        await gate;
        granted.push(name);
        return run();
      });
      tail = result.catch(() => undefined);
      return result;
    },
  };
};

let locks: ReturnType<typeof createFakeWebLocks>;

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  locks = createFakeWebLocks();
  vi.stubGlobal('navigator', { locks });
});

const bootTab = async () => {
  vi.resetModules();
  return (await import('src/infrastructure/finish-local-data-wipe')).finishPendingLocalDataWipe;
};

const fakeClock = () => vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
const expireAll = () => vi.advanceTimersByTime(PREPARATION_TTL_MS + 1);
const writeClaim = (owner: string, at = Date.now()) =>
  localStorage.setItem(LOCAL_DATA_WIPE_PREPARE, JSON.stringify({ owner, at }));
const peer = { owner: 'peer-tab', stop: () => undefined, isLost: () => false };

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

test('prepareLocalDataWipe only freezes sync; nothing is authorised until commit', async () => {
  const preparation = await prepareLocalDataWipe();
  expect(isSyncFrozen()).toBe(true);
  expect(isLocalDataWipePending()).toBe(false);
  await cancelLocalDataWipe(preparation);
  expect(isSyncFrozen()).toBe(false);
});

test('commitLocalDataWipe authorises only the live owner of the pause, once', async () => {
  const preparation = await prepareLocalDataWipe();
  const [first, second] = await Promise.all([
    commitLocalDataWipe(preparation),
    commitLocalDataWipe(preparation),
  ]);
  expect([first, second]).toEqual([true, false]);
  expect(isLocalDataWipePending()).toBe(true);
});

test('prepareLocalDataWipe refuses to take over a peer tab\'s live review', async () => {
  await prepareLocalDataWipe();
  await expect(prepareLocalDataWipe()).rejects.toThrow(LocalDataWipeBusyError);
});

test('a peer cancelling with its own claim cannot lift this tab\'s pause', async () => {
  const mine = await prepareLocalDataWipe();
  await cancelLocalDataWipe(peer);
  expect(isSyncFrozen()).toBe(true);
  expect(await commitLocalDataWipe(mine)).toBe(true);
});

test('commitLocalDataWipe refuses after a peer replaced the claim', async () => {
  const mine = await prepareLocalDataWipe();
  writeClaim('peer-tab');
  expect(await commitLocalDataWipe(mine)).toBe(false);
  expect(isLocalDataWipePending()).toBe(false);
});

test('a tab booting during a live review deletes nothing and keeps the pause', async () => {
  await seedDatabase('orgnote');
  const preparation = await prepareLocalDataWipe();

  await (await bootTab())();

  expect(await exists('orgnote')).toBe(true);
  expect(isSyncFrozen()).toBe(true);
  expect(await commitLocalDataWipe(preparation)).toBe(true);
});

test('the boot hook recovers a review abandoned by a crashed tab without deleting data', async () => {
  fakeClock();
  await seedDatabase('orgnote');
  const crashed = await prepareLocalDataWipe();
  crashed.stop();
  expireAll();
  expect(isSyncFrozen()).toBe(false);

  await (await bootTab())();

  expect(localStorage.getItem(LOCAL_DATA_WIPE_PREPARE)).toBeNull();
  expect(await exists('orgnote')).toBe(true);
  expect(await commitLocalDataWipe(crashed)).toBe(false);
  expect(isLocalDataWipePending()).toBe(false);
});

test('prepareLocalDataWipe keeps a slow recount alive while its heartbeat is delivered on time', async () => {
  fakeClock();
  const preparation = await prepareLocalDataWipe();
  for (let beat = 0; beat < 7; beat++) await vi.advanceTimersByTimeAsync(10_000);
  expect(isSyncFrozen()).toBe(true);
  expect(await commitLocalDataWipe(preparation)).toBe(true);
});

test('a heartbeat delivered after a clock jump never revives an expired claim', async () => {
  fakeClock();
  const preparation = await prepareLocalDataWipe();
  vi.setSystemTime(Date.now() + PREPARATION_TTL_MS + 1_000);
  expect(isSyncFrozen()).toBe(false);
  await vi.advanceTimersToNextTimerAsync();
  expect(isSyncFrozen()).toBe(false);
  expect(preparation.isLost()).toBe(true);
  expect(await commitLocalDataWipe(preparation)).toBe(false);
  expect(isLocalDataWipePending()).toBe(false);
});

test('a lost claim stays lost even if the same owner id reappears', async () => {
  fakeClock();
  const preparation = await prepareLocalDataWipe();
  vi.setSystemTime(Date.now() + PREPARATION_TTL_MS + 1_000);
  await vi.advanceTimersToNextTimerAsync();
  writeClaim(preparation.owner);
  expect(await commitLocalDataWipe(preparation)).toBe(false);
});

test('a pause taken over after expiry cannot be committed by its old owner', async () => {
  fakeClock();
  const old = await prepareLocalDataWipe();
  old.stop();
  expireAll();
  const next = await prepareLocalDataWipe();
  expect(await commitLocalDataWipe(old)).toBe(false);
  expect(isLocalDataWipePending()).toBe(false);
  expect(await commitLocalDataWipe(next)).toBe(true);
});

test('claim transitions and the wipe run under a dedicated Web Lock, not the sync writer lock', async () => {
  const preparation = await prepareLocalDataWipe();
  await commitLocalDataWipe(preparation);
  await completeLocalDataWipe();
  expect(new Set(locks.granted)).toEqual(new Set(['orgnote.local-data-wipe']));
  expect(locks.granted).toHaveLength(3);
});

test('two tabs booting for the same wipe never delete data created after the first one finished', async () => {
  await seedDatabase('orgnote');
  await commitLocalDataWipe(await prepareLocalDataWipe());
  const [bootA, bootB] = [await bootTab(), await bootTab()];

  const first = bootA();
  const release = locks.delayNextGrant();
  const second = bootB();
  await first;
  expect(isLocalDataWipePending()).toBe(false);
  await seedDatabase('simple-fs');
  localStorage.setItem('auth', '{"token":"new-session"}');
  release();
  await second;

  expect(await exists('simple-fs')).toBe(true);
  expect(localStorage.getItem('auth')).toBe('{"token":"new-session"}');
});

test('completeLocalDataWipe runs one tab at a time, including its async steps', async () => {
  await seedDatabase('orgnote');
  await commitLocalDataWipe(await prepareLocalDataWipe());
  const steps: string[] = [];
  let finishA = () => undefined as void;
  const a = completeLocalDataWipe({
    releaseFolderAccess: () => new Promise<void>((resolve) => {
      steps.push('a:start');
      finishA = () => {
        steps.push('a:end');
        resolve();
      };
    }),
  });
  const b = completeLocalDataWipe({ releaseFolderAccess: async () => void steps.push('b') });
  await vi.waitFor(() => expect(steps).toEqual(['a:start']));
  finishA();
  await Promise.all([a, b]);
  expect(steps).toEqual(['a:start', 'a:end']);
  expect(await exists('orgnote')).toBe(false);
});

test('clearStalePreparation re-reads under the lock and keeps a claim made after a stale read', async () => {
  writeClaim('crashed-tab', Date.now() - PREPARATION_TTL_MS - 1_000);
  const release = locks.delayNextGrant();
  const cleanup = clearStalePreparation();
  writeClaim('fresh-tab');
  release();
  await cleanup;
  expect(isSyncFrozen()).toBe(true);
});

test('without Web Locks no wipe can be prepared or run, and nothing is deleted', async () => {
  vi.stubGlobal('navigator', {});
  await seedDatabase('orgnote');
  await expect(prepareLocalDataWipe()).rejects.toThrow(LocalDataWipeUnsupportedError);
  localStorage.setItem(LOCAL_DATA_WIPE_BARRIER, '1');
  await expect(completeLocalDataWipe()).rejects.toThrow(LocalDataWipeUnsupportedError);
  expect(await exists('orgnote')).toBe(true);
  expect(isLocalDataWipePending()).toBe(true);
  await clearStalePreparation();
});

test('an unreadable pause marker never freezes sync and is cleared at boot', async () => {
  localStorage.setItem(LOCAL_DATA_WIPE_PREPARE, '1700000000000');
  expect(isSyncFrozen()).toBe(false);
  await clearStalePreparation();
  expect(localStorage.getItem(LOCAL_DATA_WIPE_PREPARE)).toBeNull();
});

test('clearStalePreparation never touches a committed wipe', async () => {
  fakeClock();
  const preparation = await prepareLocalDataWipe();
  await commitLocalDataWipe(preparation);
  expireAll();
  await clearStalePreparation();
  expect(isLocalDataWipePending()).toBe(true);
  expect(isSyncFrozen()).toBe(true);
});

test('completeLocalDataWipe removes only OrgNote data and leaves other apps on the origin alone', async () => {
  await seedDatabase('orgnote');
  await seedDatabase('simple-fs');
  await seedDatabase('other-app');
  const persisted = ['auth', 'sync', 'orgnote.store.renamed-store', 'orgnote.sync.epoch'];
  persisted.forEach((key) => localStorage.setItem(key, '{"token":"secret"}'));
  localStorage.setItem('other-app-key', 'keep');
  sessionStorage.setItem('other-app-session', 'keep');
  await commitLocalDataWipe(await prepareLocalDataWipe());

  const releaseFolderAccess = vi.fn(async () => undefined);
  await completeLocalDataWipe({ releaseFolderAccess });

  expect(releaseFolderAccess).toHaveBeenCalledOnce();
  expect(await exists('orgnote')).toBe(false);
  expect(await exists('simple-fs')).toBe(false);
  expect(await exists('other-app')).toBe(true);
  persisted.forEach((key) => expect(localStorage.getItem(key)).toBeNull());
  expect(localStorage.length).toBe(1);
  expect(localStorage.getItem('other-app-key')).toBe('keep');
  expect(sessionStorage.getItem('other-app-session')).toBe('keep');
  expect(isLocalDataWipePending()).toBe(false);
});

test('completeLocalDataWipe keeps the barrier and reports a database held open by another tab', async () => {
  await seedDatabase('orgnote');
  const held = await holdOpenIgnoringVersionChange('orgnote');
  await commitLocalDataWipe(await prepareLocalDataWipe());

  const error = await completeLocalDataWipe({ blockedTimeoutMs: 50 }).catch((caught) => caught);
  held.close();

  expect(error).toBeInstanceOf(LocalDataWipeBlockedError);
  expect(isLocalDataWipePending()).toBe(true);
});

test('reloadOnLocalDataWipe reloads other tabs only when the barrier is set', () => {
  const reload = vi.fn();
  reloadOnLocalDataWipe(reload);
  const fire = (key: string, newValue: string | null) =>
    window.dispatchEvent(new StorageEvent('storage', { key, newValue }));

  fire('settings', '1');
  fire(LOCAL_DATA_WIPE_BARRIER, null);
  expect(reload).not.toHaveBeenCalled();
  fire(LOCAL_DATA_WIPE_BARRIER, '1');
  expect(reload).toHaveBeenCalledOnce();
});

test('a wipe pending from before the owned namespace removes legacy store keys and keeps foreign ones', async () => {
  ['auth', 'sync', 'settings'].forEach((key) => localStorage.setItem(key, '{"legacy":true}'));
  localStorage.setItem('theme', 'foreign');
  localStorage.setItem(LOCAL_DATA_WIPE_BARRIER, '1');

  await (await bootTab())();

  expect(localStorage.length).toBe(1);
  expect(localStorage.getItem('theme')).toBe('foreign');
  expect(isLocalDataWipePending()).toBe(false);
});
