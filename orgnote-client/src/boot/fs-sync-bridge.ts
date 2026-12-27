import { defineBoot } from '#q-app/wrappers';
import {
  FULL_VERIFICATION_INTERVAL_MS,
  createSyncPathIgnore,
  getExtensionRuntimeRootPath,
  hookStoreActions,
  join,
  toAbsolutePath,
  type StoreActionHooks,
} from 'orgnote-api';
import { to } from 'orgnote-api/utils';
import { reporter } from 'src/boot/report';
import { useFileSystemStore } from 'src/stores/file-system';
import { useFileWatcherStore } from 'src/stores/file-watcher';
import { useSyncStore } from 'src/stores/sync';
import { debounce } from 'src/utils/debounce';
import { isPathInsideRoot } from 'src/utils/is-path-inside-root';

const FS_SYNC_DEBOUNCE_MS = 1200;
const LISTINGS_PER_VERIFICATION = 6;
const LIST_INTERVAL_MS = FULL_VERIFICATION_INTERVAL_MS / LISTINGS_PER_VERIFICATION;

const scheduleReconciliation = (sync: ReturnType<typeof useSyncStore>) => {
  let listings = 0;
  setInterval(async () => {
    if (++listings === LISTINGS_PER_VERIFICATION) {
      listings = 0;
      sync.requestFullVerification();
    }
    const result = await to(() => sync.sync(), 'Failed to reconcile local files')();
    if (result.isErr()) reporter.reportWarning(result.error);
  }, LIST_INTERVAL_MS);
};

type FileSystemPiniaStore = ReturnType<typeof useFileSystemStore>;
type FilePath = Parameters<FileSystemPiniaStore['writeFile']>[0];
type ScheduleSync = (paths: readonly FilePath[]) => void;

const normalizeActionPath = (path: FilePath): string =>
  toAbsolutePath(typeof path === 'string' ? path : join(...path));

const isExtensionRuntimePath = (path: string): boolean =>
  isPathInsideRoot(path, toAbsolutePath(getExtensionRuntimeRootPath()));

const createFileSyncHooks = (
  scheduleSync: ScheduleSync,
): StoreActionHooks<FileSystemPiniaStore> => ({
  writeFile: { after: ({ args: [path] }) => scheduleSync([path]) },
  rename: {
    after: ({ args: [sourcePath, destinationPath] }) => scheduleSync([sourcePath, destinationPath]),
  },
  deleteFile: { after: ({ args: [path] }) => scheduleSync([path]) },
  mkdir: { after: ({ args: [path] }) => scheduleSync([path]) },
  rmdir: { after: ({ args: [path] }) => scheduleSync([path]) },
  copyFile: {
    after: ({ args: [, destinationPath] }) => scheduleSync([destinationPath]),
  },
});

export default defineBoot(({ store }) => {
  const syncStore = useSyncStore(store);
  const fileSystemStore = useFileSystemStore(store);
  const pending = new Set<string>();
  const flush = async () => {
    const paths = [...pending];
    pending.clear();
    const result = await to(() => syncStore.sync(paths), 'Failed to sync after fs action')();
    if (result.isErr()) reporter.reportWarning(result.error);
  };
  const runDebouncedSync = debounce(flush, FS_SYNC_DEBOUNCE_MS);
  const ignore = createSyncPathIgnore();
  const scheduleSync: ScheduleSync = (paths) => {
    const tracked = paths.map(normalizeActionPath).filter((path) => !isExtensionRuntimePath(path) && !ignore(path));
    if (!tracked.length) return;
    tracked.forEach((path) => pending.add(path));
    runDebouncedSync();
  };

  hookStoreActions(fileSystemStore, createFileSyncHooks(scheduleSync));
  useFileWatcherStore(store).watch('/', ({ path, previousPath }) => {
    scheduleSync(previousPath ? [previousPath, path] : [path]);
  }, { recursive: true });
  scheduleReconciliation(syncStore);
});
