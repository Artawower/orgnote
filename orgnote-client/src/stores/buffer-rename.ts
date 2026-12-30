import {
  ErrorBufferNotSaved,
  ErrorBufferRenameRejected,
  ErrorFileAlreadyExists,
  buildBufferUri,
  isOrgGpgFile,
  toAbsolutePath,
  toRelativePath,
  withSyncPathLocks,
  type Buffer,
  type BufferRenameRejection,
  type BufferStore,
  type RenameFileOptions,
} from 'orgnote-api';
import { to } from 'orgnote-api/utils';
import { api } from 'src/boot/api';
import { reporter } from 'src/boot/report';
import { isBufferDirty } from 'src/infrastructure/sync/sync-buffer';
import { keepPathForm } from 'src/utils/keep-path-form';
import { markRenaming, unmarkRenaming } from 'src/utils/renaming-paths';
import { retargetFileTabs } from 'src/utils/retarget-file-tabs';
import { useBufferViewStateStore } from './buffer-view-state';
import { useFileGuardStore } from './file-guard';

const RENAME_SYNC_TIMEOUT_MS = 10_000;
const FILE_SCHEME = 'file';

export interface BufferRenameDeps {
  readonly fileBuffers: (absolutePath: string) => Buffer[];
  readonly save: (buffer: Buffer) => Promise<boolean>;
  readonly matchesDisk: (buffer: Buffer) => Promise<boolean>;
  // Stops autosave and returns the function that restarts it (and saves pending edits).
  readonly holdAutoSave: (buffer: Buffer) => () => void;
  readonly rebind: (buffer: Buffer, previousUri: string) => void;
}

interface RenameRequest {
  readonly source: string;
  readonly target: string;
  readonly sessionId?: number;
  readonly beforeMove?: RenameFileOptions['beforeMove'];
}

const fileUri = (path: string): string => buildBufferUri(FILE_SCHEME, path);

const waitAtMost = (promise: Promise<void>, ms: number): Promise<void> =>
  Promise.race([promise, new Promise<void>((resolve) => setTimeout(resolve, ms))]);

const reject = (reason: BufferRenameRejection): never => {
  throw new ErrorBufferRenameRejected(reason);
};

const assertRequestAllowed = ({ source, target }: RenameRequest): void => {
  if (isOrgGpgFile(source) !== isOrgGpgFile(target)) reject('encryption-change');
  if (useFileGuardStore().isReadOnly(target)) reject('read-only-target');
};

const flushSourceSync = async (source: string): Promise<void> => {
  const flushed = await to(() =>
    waitAtMost(api.core.useSync().sync([source]), RENAME_SYNC_TIMEOUT_MS),
  )();
  if (flushed.isErr()) reporter.reportWarning(flushed.error);
};

const moveFile = (request: RenameRequest): Promise<void> =>
  api.core.useFileSystem().rename(request.source, request.target, {
    overwrite: false,
    sessionId: request.sessionId,
  });

const updateActiveEditorPath = (previousPath: string, nextPath: string): void => {
  const editor = api.core.useEditor();
  if (editor.activeContext?.filePath !== previousPath) return;
  editor.updateActiveContext({ filePath: nextPath });
};

const moveClosedFileViewState = ({ source, target }: RenameRequest): void => {
  const viewState = useBufferViewStateStore();
  viewState.moveBuffer(fileUri(source), fileUri(target));
  viewState.moveBuffer(fileUri(toRelativePath(source)), fileUri(toRelativePath(target)));
};

export const createBufferRename = (deps: BufferRenameDeps) => {
  const handoffAliases = new Map<string, Buffer>();

  const assertMovable = ({ source, target }: RenameRequest, buffer?: Buffer): void => {
    const owners = deps.fileBuffers(source);
    if (owners.length > 1) reject('ambiguous-buffer');
    if (owners[0] !== buffer) reject('buffer-changed');
    if (buffer?.isLoading) reject('buffer-busy');
    if (deps.fileBuffers(target).some((other) => other !== buffer)) {
      throw new ErrorFileAlreadyExists(target);
    }
  };

  const publish = (buffer: Buffer, target: string): string => {
    const previousUri = buffer.uri;
    const nextPath = keepPathForm(buffer.path, target);
    handoffAliases.set(previousUri, buffer);
    buffer.uri = fileUri(nextPath);
    buffer.path = nextPath;
    deps.rebind(buffer, previousUri);
    return previousUri;
  };

  const moveUnderLocks = (request: RenameRequest, buffer?: Buffer) =>
    withSyncPathLocks([request.source, request.target], async () => {
      assertMovable(request, buffer);
      if (buffer && !(await deps.matchesDisk(buffer))) reject('buffer-changed');
      if (request.beforeMove && !(await request.beforeMove())) reject('superseded');
      assertMovable(request, buffer);
      await moveFile(request);
      return buffer ? publish(buffer, request.target) : undefined;
    });

  const saveAndMove = async (buffer: Buffer, request: RenameRequest): Promise<string | undefined> => {
    const wasDirty = isBufferDirty(buffer);
    if (!(await deps.save(buffer))) throw new ErrorBufferNotSaved();
    if (wasDirty) await flushSourceSync(request.source);
    return moveUnderLocks(request, buffer);
  };

  const withBufferHeld = async <T>(buffer: Buffer, run: () => Promise<T>): Promise<T> => {
    buffer.referenceCount += 1;
    const resumeAutoSave = deps.holdAutoSave(buffer);
    try {
      return await run();
    } finally {
      buffer.referenceCount -= 1;
      resumeAutoSave();
    }
  };

  const renameOpenBuffer = async (buffer: Buffer, request: RenameRequest): Promise<void> => {
    assertMovable(request, buffer);
    const previousPath = buffer.path;
    const previousUri = await withBufferHeld(buffer, () => saveAndMove(buffer, request));
    try {
      updateActiveEditorPath(previousPath, buffer.path);
      await retargetFileTabs(api, { from: request.source, to: request.target });
    } finally {
      if (previousUri && handoffAliases.get(previousUri) === buffer) handoffAliases.delete(previousUri);
    }
  };

  const renameClosedFile = async (request: RenameRequest): Promise<void> => {
    await moveUnderLocks(request);
    moveClosedFileViewState(request);
    await retargetFileTabs(api, { from: request.source, to: request.target });
  };

  const renameMarked = async (request: RenameRequest, buffer?: Buffer): Promise<void> => {
    markRenaming(request.source);
    try {
      await (buffer ? renameOpenBuffer(buffer, request) : renameClosedFile(request));
    } finally {
      unmarkRenaming(request.source);
    }
  };

  const renameFile: BufferStore['renameFile'] = async (path, newPath, options = {}) => {
    const request: RenameRequest = {
      source: toAbsolutePath(path),
      target: toAbsolutePath(newPath),
      sessionId: options.sessionId ?? api.core.useFileSystemManager().currentSession?.id,
      beforeMove: options.beforeMove,
    };
    if (request.source === request.target) return;
    assertRequestAllowed(request);
    const [buffer] = deps.fileBuffers(request.source);
    if (options.expectedBuffer && buffer !== options.expectedBuffer) reject('buffer-changed');
    await renameMarked(request, buffer);
  };

  const aliasFor = (uri: string): Buffer | undefined => handoffAliases.get(uri);

  return { renameFile, aliasFor };
};
