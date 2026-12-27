import {
  I18N,
  hasConflict,
  scanLocalFiles,
  type Buffer,
  type FileSystem,
  type LocalFile,
  type SyncedFile,
} from 'orgnote-api';
import { to } from 'orgnote-api/utils';
import { api } from 'src/boot/api';
import { reporter } from 'src/boot/report';
import LocalDataWipeReview from 'src/containers/LocalDataWipeReview.vue';
import { SIMPLE_FS_NAME, useSimpleFs } from 'src/infrastructure/file-systems/simple-fs';
import { isBufferDirty } from 'src/infrastructure/sync/sync-buffer';
import { withSyncWriter } from 'src/infrastructure/sync/sync-cycle';
import {
  LocalDataWipeBusyError,
  cancelLocalDataWipe,
  commitLocalDataWipe,
  prepareLocalDataWipe,
  type WipePreparation,
} from 'src/utils/local-data-wipe';

const QUIESCE_TIMEOUT_MS = 5_000;

const RISK_FIELDS = ['unsaved', 'unsynced', 'conflicts', 'held', 'parkedAppNotes'] as const;

type RiskCounts = Record<(typeof RISK_FIELDS)[number], number>;

export interface LocalDataSummary extends RiskCounts {
  unknown: boolean;
  appStorage: boolean;
}

interface SummaryInput {
  files: Record<string, SyncedFile>;
  localFiles?: readonly LocalFile[];
  parkedAppNotes?: number;
  buffers: readonly Buffer[];
  fsName: string;
  settled?: boolean;
}

const isUnsent = (file: SyncedFile): boolean =>
  !hasConflict(file) && (file.status !== 'synced' || Boolean(file.attemptedHash));

const differsFromSync = (local: LocalFile, stored?: SyncedFile): boolean =>
  !stored || stored.size !== local.size || stored.mtime !== local.mtime;

const unsentPaths = ({ files, localFiles = [] }: SummaryInput): Set<string> => {
  const tracked = Object.entries(files).filter(([, file]) => isUnsent(file)).map(([path]) => path);
  const changed = localFiles.filter((local) => differsFromSync(local, files[local.path]));
  return new Set([...tracked, ...changed.map((local) => local.path)]);
};

export const summarizeLocalData = (input: SummaryInput): LocalDataSummary => {
  const entries = Object.values(input.files);
  return {
    unsaved: input.buffers.filter(isBufferDirty).length,
    unsynced: unsentPaths(input).size,
    conflicts: entries.filter(hasConflict).length,
    held: entries.filter((file) => file.deletionHeld).length,
    parkedAppNotes: input.parkedAppNotes ?? 0,
    unknown: !input.localFiles || input.parkedAppNotes === undefined || input.settled === false,
    appStorage: input.fsName === SIMPLE_FS_NAME,
  };
};

export const hasMoreRisk = (next: LocalDataSummary, confirmed: LocalDataSummary): boolean =>
  (next.unknown && !confirmed.unknown) || RISK_FIELDS.some((field) => next[field] > confirmed[field]);

const listFiles = async (fs: FileSystem | undefined): Promise<LocalFile[] | undefined> => {
  if (!fs) return undefined;
  const listed = await to(() => scanLocalFiles(fs, '/'))();
  return listed.isOk() ? listed.value : undefined;
};

const countParkedAppNotes = async (fsName: string): Promise<number | undefined> => {
  if (fsName === SIMPLE_FS_NAME) return 0;
  return (await listFiles(useSimpleFs()))?.length;
};

const currentSummary = async (settled?: boolean): Promise<LocalDataSummary> => {
  const manager = api.core.useFileSystemManager();
  return summarizeLocalData({
    files: api.core.useSync().stateData?.files ?? {},
    localFiles: await listFiles(manager.currentFs),
    parkedAppNotes: await countParkedAppNotes(manager.currentFsName),
    buffers: api.core.useBuffers().allBuffers,
    fsName: manager.currentFsName,
    settled,
  });
};

const confirmWipe = async (summary: LocalDataSummary): Promise<boolean> => {
  const modal = api.ui.useModal();
  const approval = Symbol();
  const resolver = (confirmed?: boolean) => modal.close(confirmed === true ? approval : undefined);
  const result = await modal.open(LocalDataWipeReview, {
    title: I18N.CLEAR_ALL_LOCAL_DATA,
    closable: true,
    modalProps: { summary, resolver },
  });
  return result === approval;
};

const isSettled = async (run: () => Promise<unknown>): Promise<boolean> => (await to(run)()).isOk();

const settleSyncInAllTabs = (): Promise<boolean> =>
  Promise.race<boolean>([
    Promise.all([
      isSettled(() => api.core.useSync().sync()),
      isSettled(() => withSyncWriter(async () => undefined)),
    ]).then((settled) => settled.every(Boolean)),
    new Promise<boolean>((resolve) => setTimeout(() => resolve(false), QUIESCE_TIMEOUT_MS)),
  ]);

const recount = async (): Promise<LocalDataSummary | undefined> => {
  const result = await to(async () => currentSummary(await settleSyncInAllTabs()))();
  if (result.isOk()) return result.value;
  reporter.reportWarning(result.error);
  return undefined;
};

const confirmSettled = async (summary: LocalDataSummary): Promise<WipePreparation | undefined> => {
  if (!(await confirmWipe(summary))) return undefined;
  const preparation = await prepareLocalDataWipe();
  const settled = await recount();
  if (settled && !hasMoreRisk(settled, summary)) return preparation;
  await cancelLocalDataWipe(preparation);
  return settled ? confirmSettled(settled) : undefined;
};

export const clearLocalData = async (): Promise<void> => {
  const preparation = await confirmSettled(await currentSummary());
  if (!preparation) return;
  if (!(await commitLocalDataWipe(preparation))) throw new LocalDataWipeBusyError();
  void to(() => api.core.useAuth().logout())().then((result) => {
    if (result.isErr()) reporter.reportWarning(result.error);
  });
  window.location.reload();
};
