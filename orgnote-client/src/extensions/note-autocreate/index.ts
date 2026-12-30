import {
  DefaultCommands,
  ErrorFileAlreadyExists,
  findAvailableBaseName,
  join,
  toAbsolutePath,
  type CommandWrapperContext,
  type CreateNoteOptions,
  type Extension,
  type OrgNoteApi,
} from 'orgnote-api';
import { to } from 'orgnote-api/utils';
import { reporter } from 'src/boot/report';
import { focusNoteTitle } from 'src/commands/title-command';
import { ORG_EXTENSION } from 'src/constants/org-file-extension';
import { UNTITLED_PAGE } from 'src/constants/untitled-page';

const WRAPPER_ID = 'note-autocreate.untitled-note';
const WRAPPER_PRIORITY = 200;
const MAX_CREATE_ATTEMPTS = 3;
const ROOT_DIR = '/';

const ORG_FILE_SUFFIX = `.${ORG_EXTENSION}`;

export const findUntitledTitle = (fileNames: string[]): string =>
  findAvailableBaseName(UNTITLED_PAGE, ORG_FILE_SUFFIX, fileNames);

type CreateNoteContext = CommandWrapperContext<CreateNoteOptions, string>;

export class CurrentFolderUnreadableError extends Error {
  constructor() {
    super('Failed to read the current folder; asking for a file name instead');
    this.name = 'CurrentFolderUnreadableError';
  }
}

const readFolderNames = async (api: OrgNoteApi, dir: string): Promise<string[] | undefined> => {
  const files = await to(api.core.useFileSystem().readDir)(dir);
  if (files.isOk()) return files.value.map((file) => file.name);
  reporter.reportWarning(new CurrentFolderUnreadableError());
  return undefined;
};

const isCollisionAt = (error: unknown, path: string): boolean =>
  error instanceof ErrorFileAlreadyExists && toAbsolutePath(error.path) === toAbsolutePath(path);

const createUntitledNote = async (
  context: CreateNoteContext,
  dir: string,
  attempt = 1,
): Promise<string | undefined> => {
  const { api, params, next } = context;
  const names = await readFolderNames(api, dir);
  if (!names) return await next();

  const title = findUntitledTitle(names);
  const path = join(dir, `${title}${ORG_FILE_SUFFIX}`);
  const data = { ...params.data, path, title: params.data?.title ?? title };
  const created = await to(next)({ ...params, data });
  if (created.isOk()) return created.value;

  const canRetry = isCollisionAt(created.error, path) && attempt < MAX_CREATE_ATTEMPTS;
  if (!canRetry) throw created.error;
  return await createUntitledNote(context, dir, attempt + 1);
};

const supplyUntitledNote = async (context: CreateNoteContext): Promise<string | undefined> => {
  if (context.params.data?.path) return await context.next();

  const dir = context.api.core.useFileManager().path || ROOT_DIR;
  const created = await createUntitledNote(context, dir);
  if (created) void focusNoteTitle(context.api, created);
  return created;
};

const unwrapByApi = new WeakMap<OrgNoteApi, () => void>();

export const noteAutocreateExtension: Extension = {
  onMounted: async (api) => {
    const unwrap = api.core.useCommands().wrap<CreateNoteOptions, string>(
      DefaultCommands.CREATE_NOTE,
      { id: WRAPPER_ID, priority: WRAPPER_PRIORITY, handler: supplyUntitledNote },
    );
    unwrapByApi.set(api, unwrap);
  },
  onUnmounted: async (api) => {
    unwrapByApi.get(api)?.();
    unwrapByApi.delete(api);
  },
};

export { noteAutocreateManifest } from './manifest';
