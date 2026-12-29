import { parseBufferUri, RouteNames, toAbsolutePath } from 'orgnote-api';
import type { FileSystemChange, OrgNoteApi, Tab } from 'orgnote-api';
import type { Router, RouterHistory } from 'vue-router';
import { isPresent } from 'orgnote-api/utils';
import { isBufferDirty } from 'src/infrastructure/sync/sync-buffer';
import { extractPathFromRoute } from './extract-path-from-route';
import { isPathInsideRoot } from './is-path-inside-root';

const FILE_SCHEME = 'file';

const getFilePath = (uri?: string): string | undefined => {
  if (!uri) return;
  const { scheme, path } = parseBufferUri(uri);
  return scheme === FILE_SCHEME ? toAbsolutePath(path) : undefined;
};

const isDeletedPath = (deletedPath: string, path?: string): boolean =>
  isPresent(path) && isPathInsideRoot(path, deletedPath);

// Memory history starts with an empty START entry; createPaneRouter always pushes InitialPage after it.
const peekPreviousLocation = (history: RouterHistory): string | undefined => {
  history.go(-1, false);
  const previous = history.location;
  history.go(1, false);
  return previous || undefined;
};

const getLocationFilePath = (router: Router, location?: string): string | undefined =>
  location ? getFilePath(extractPathFromRoute(router.resolve(location))) : undefined;

const leaveTab = async (tab: Tab, deletedPath: string): Promise<void> => {
  const router = tab.router;
  const previous = peekPreviousLocation(router.options.history);
  if (previous && !isDeletedPath(deletedPath, getLocationFilePath(router, previous))) {
    router.back();
    return;
  }
  await router.replace({ name: RouteNames.InitialPage, params: { tabId: tab.id } });
};

const hasUnsavedChanges = (api: OrgNoteApi, uri: string): boolean => {
  const buffer = api.core.useBuffers().getBufferByUri(uri);
  return isPresent(buffer) && isBufferDirty(buffer);
};

const getTargetUri = (router: Router): string | undefined =>
  extractPathFromRoute(router.resolve(router.options.history.location));

const showsDeletedFile = (api: OrgNoteApi, tab: Tab, deletedPath: string): boolean => {
  const uri = getTargetUri(tab.router);
  if (!uri || !isDeletedPath(deletedPath, getFilePath(uri))) return false;
  return !hasUnsavedChanges(api, uri);
};

const getAllTabs = (api: OrgNoteApi): Tab[] =>
  Object.values(api.core.usePane().panes).flatMap((pane) => Object.values(pane.value.tabs.value));

export const leaveDeletedFileTabs = async (
  api: OrgNoteApi,
  change: FileSystemChange,
): Promise<void> => {
  if (change.type !== 'delete') return;
  const deletedPath = toAbsolutePath(change.path);
  const tabs = getAllTabs(api).filter((tab) => showsDeletedFile(api, tab, deletedPath));
  await Promise.all(tabs.map((tab) => leaveTab(tab, deletedPath)));
};
