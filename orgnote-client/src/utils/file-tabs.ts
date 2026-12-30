import { parseBufferUri, toAbsolutePath, type OrgNoteApi, type Tab } from 'orgnote-api';

const FILE_SCHEME = 'file';

export const fileUriToPath = (uri?: string): string | undefined => {
  if (!uri) return;
  const { scheme, path } = parseBufferUri(uri);
  return scheme === FILE_SCHEME ? toAbsolutePath(path) : undefined;
};

export const getAllTabs = (api: OrgNoteApi): Tab[] =>
  Object.values(api.core.usePane().panes).flatMap((pane) => Object.values(pane.value.tabs.value));
