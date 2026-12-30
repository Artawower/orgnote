import {
  ErrorBufferNotSaved,
  ErrorBufferRenameRejected,
  ErrorFileAlreadyExists,
  I18N,
  fileNameKey,
  getFileName,
  parseBufferUri,
  toAbsolutePath,
  type Buffer,
  type Extension,
  type OrgNoteApi,
  type TitleCommittedEvent,
} from 'orgnote-api';
import { to } from 'orgnote-api/utils';
import { reporter } from 'src/boot/report';
import { getFileDirPath } from 'src/utils/get-file-dir-path';
import { planTitleRename } from './rename-plan';

const FILE_SCHEME = 'file';

type NoticeLevel = 'info' | 'warning';

class FolderUnreadableError extends Error {
  constructor() {
    super('Folder could not be listed');
    this.name = 'FolderUnreadableError';
  }
}

interface TitleRequest {
  readonly title: string;
  readonly sessionId?: number;
}

const notify = (api: OrgNoteApi, message: I18N, level: NoticeLevel): void => {
  api.core.useNotifications().notify({ message, level });
};

const fileBufferFor = (api: OrgNoteApi, uri: string): Buffer | undefined => {
  if (parseBufferUri(uri).scheme !== FILE_SCHEME) return;
  const buffer = api.core.useBuffers().getBufferByUri(uri);
  if (buffer?.scheme !== FILE_SCHEME || buffer.guard?.readonly) return;
  return buffer;
};

const isOtherOpenBuffer = (api: OrgNoteApi, buffer: Buffer, target: string): boolean =>
  api.core.useBuffers().getFileBuffers(target).some((open) => open !== buffer);

const isSiblingNameTaken = async (api: OrgNoteApi, source: string, target: string) => {
  const siblings = await to(api.core.useFileSystem().readDir)(getFileDirPath(target));
  if (siblings.isErr()) throw new FolderUnreadableError();
  const sourceName = getFileName(source);
  const targetKey = fileNameKey(getFileName(target));
  return siblings.value.some((file) => file.name !== sourceName && fileNameKey(file.name) === targetKey);
};

const isNameTaken = async (api: OrgNoteApi, buffer: Buffer, target: string): Promise<boolean> =>
  isOtherOpenBuffer(api, buffer, target) ||
  (await isSiblingNameTaken(api, toAbsolutePath(buffer.path), target));

const FAILURE_NOTICES: ReadonlyArray<[new (...args: never[]) => Error, I18N]> = [
  [ErrorFileAlreadyExists, I18N.TITLE_SYNC_NAME_TAKEN],
  [ErrorBufferNotSaved, I18N.TITLE_SYNC_UNSAVED],
  [FolderUnreadableError, I18N.TITLE_SYNC_FOLDER_UNREADABLE],
  [ErrorBufferRenameRejected, I18N.TITLE_SYNC_REJECTED],
];

const isSuperseded = (error: Error): boolean =>
  error instanceof ErrorBufferRenameRejected && error.reason === 'superseded';

const reportRenameFailure = (api: OrgNoteApi, error: Error): void => {
  if (isSuperseded(error)) return;
  const notice = FAILURE_NOTICES.find(([type]) => error instanceof type)?.[1];
  if (notice) return notify(api, notice, 'warning');
  reporter.reportError(error);
};

const createTitleCommitHandler = (api: OrgNoteApi) => {
  const latest = new WeakMap<Buffer, TitleRequest>();
  const queues = new WeakMap<Buffer, Promise<void>>();
  let disposed = false;

  const isCurrent = (buffer: Buffer, request: TitleRequest): boolean =>
    !disposed && latest.get(buffer) === request;

  const confirmMove = async (buffer: Buffer, request: TitleRequest, target: string) => {
    if (!isCurrent(buffer, request)) return false;
    const taken = await isSiblingNameTaken(api, toAbsolutePath(buffer.path), target);
    if (!isCurrent(buffer, request)) return false;
    if (taken) throw new ErrorFileAlreadyExists(target);
    return true;
  };

  const renameToTitle = async (buffer: Buffer, request: TitleRequest): Promise<void> => {
    if (!isCurrent(buffer, request)) return;
    const plan = planTitleRename(buffer.path, request.title);
    if (plan.kind === 'skip') return;
    if (plan.kind === 'case-only') return notify(api, I18N.TITLE_SYNC_CASE_KEPT, 'info');
    if (await isNameTaken(api, buffer, plan.target)) throw new ErrorFileAlreadyExists(plan.target);
    await api.core.useBuffers().renameFile(buffer.path, plan.target, {
      expectedBuffer: buffer,
      sessionId: request.sessionId,
      beforeMove: () => confirmMove(buffer, request, plan.target),
    });
  };

  const run = async (buffer: Buffer, request: TitleRequest): Promise<void> => {
    const result = await to(renameToTitle)(buffer, request);
    if (result.isErr()) reportRenameFailure(api, result.error);
  };

  const enqueue = (buffer: Buffer, request: TitleRequest): Promise<void> => {
    const next = (queues.get(buffer) ?? Promise.resolve()).then(() => run(buffer, request));
    queues.set(buffer, next);
    return next;
  };

  const onTitleCommitted = (event: TitleCommittedEvent): Promise<void> => {
    const buffer = fileBufferFor(api, event.uri);
    if (!buffer) return Promise.resolve();
    const sessionId = api.core.useFileSystemManager().currentSession?.id;
    const request = { title: event.title, sessionId };
    latest.set(buffer, request);
    return enqueue(buffer, request);
  };

  const dispose = (): void => {
    disposed = true;
  };

  return { onTitleCommitted, dispose };
};

const disposersByApi = new WeakMap<OrgNoteApi, () => void>();

export const titleFileSyncExtension: Extension = {
  onMounted: async (api) => {
    const handler = createTitleCommitHandler(api);
    const unsubscribe = api.core.useEditor().afterTitleCommitted(handler.onTitleCommitted);
    disposersByApi.set(api, () => {
      unsubscribe();
      handler.dispose();
    });
  },
  onUnmounted: async (api) => {
    disposersByApi.get(api)?.();
    disposersByApi.delete(api);
  },
};

export { titleFileSyncManifest } from './manifest';
