import { splitPath, type OrgNoteApi } from 'orgnote-api';
import { textToUint8Array, to } from 'orgnote-api/utils';
import { FileSystemChangedError } from 'src/infrastructure/file-systems/file-system-changed-error';
import { buildNoteContent, buildNoteFilePath } from 'src/utils/create-note-from-link';

export interface LinkedNote {
  readonly id: string;
  readonly title: string;
  readonly filePath: string;
}

export interface PersistLinkedNoteParams extends LinkedNote {
  readonly content: string;
}

export interface CreateLinkedNoteParams {
  readonly noteId: string;
  readonly title: string;
  readonly currentFilePath: string;
}

export class LinkedNoteCreationError extends Error {
  public override readonly name = 'LinkedNoteCreationError';

  public constructor(filePath: string, cause: unknown) {
    super(`Failed to create linked note: ${filePath}`, { cause });
  }
}

const currentSessionId = (api: OrgNoteApi): number | undefined =>
  api.core.useFileSystemManager().currentSession?.id;

const mapCreationError = (filePath: string) => (cause: unknown) =>
  cause instanceof LinkedNoteCreationError
    ? cause
    : new LinkedNoteCreationError(filePath, cause);

export const persistLinkedNote = (api: OrgNoteApi, params: PersistLinkedNoteParams) =>
  to(async () => {
    const sessionId = currentSessionId(api);
    await api.core
      .useFileContent()
      .create(params.filePath, textToUint8Array(params.content), { sessionId });
    if (currentSessionId(api) !== sessionId) throw new FileSystemChangedError(params.filePath);
    await api.core.useFileMeta().save({
      id: params.id,
      title: params.title,
      filePath: splitPath(params.filePath),
    });

    return { id: params.id, title: params.title, filePath: params.filePath } satisfies LinkedNote;
  }, mapCreationError(params.filePath))();

export const createLinkedNote = (api: OrgNoteApi, params: CreateLinkedNoteParams) => {
  const title = params.title.trim();
  const filePath = buildNoteFilePath(title, params.currentFilePath);
  const content = buildNoteContent(params.noteId, title);

  return persistLinkedNote(api, { id: params.noteId, title, filePath, content });
};
