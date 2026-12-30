import { RouteNames, toAbsolutePath } from 'orgnote-api';
import type { OrgNoteApi, Tab } from 'orgnote-api';
import { to } from 'orgnote-api/utils';
import type { RouteLocationNormalizedLoaded } from 'vue-router';
import { reporter } from 'src/boot/report';
import { extractPathFromRoute } from './extract-path-from-route';
import { fileUriToPath, getAllTabs } from './file-tabs';
import { keepPathForm } from './keep-path-form';
import { withHistoryReplace } from './tab-history-replace';

interface FileMove {
  readonly from: string;
  readonly to: string;
}

const routeFilePath = (route: RouteLocationNormalizedLoaded): string | undefined =>
  fileUriToPath(extractPathFromRoute(route));

const showsFile = (tab: Tab, path: string): boolean =>
  tab.router.currentRoute.value.name === RouteNames.File &&
  routeFilePath(tab.router.currentRoute.value) === path;

const retargetTab = async (tab: Tab, move: FileMove): Promise<void> => {
  const route = tab.router.currentRoute.value;
  const location = {
    name: RouteNames.File,
    params: { ...route.params, tabId: tab.id, path: keepPathForm(String(route.params.path ?? ''), move.to) },
    query: route.query,
    hash: route.hash,
  };
  const result = await to(() =>
    withHistoryReplace(tab.router, tab.router.resolve(location).fullPath, () =>
      tab.router.replace(location),
    ),
  )();
  if (result.isErr()) reporter.reportWarning(result.error);
};

export const retargetFileTabs = async (api: OrgNoteApi, move: FileMove): Promise<void> => {
  const source = toAbsolutePath(move.from);
  const tabs = getAllTabs(api).filter((tab) => showsFile(tab, source));
  await Promise.all(tabs.map((tab) => retargetTab(tab, move)));
};
