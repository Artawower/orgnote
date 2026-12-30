import { expect, test, vi } from 'vitest';
import { shallowRef } from 'vue';
import { createMemoryHistory, createRouter, type Router } from 'vue-router';
import { RouteNames, type Buffer, type FileSystemChange, type OrgNoteApi, type Tab } from 'orgnote-api';
import { leaveDeletedFileTabs } from './leave-deleted-file-tabs';
import { markRenaming, unmarkRenaming } from './renaming-paths';

const Stub = { render: () => null };

const createTabRouter = async (tabId: string, paths: string[]): Promise<Router> => {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/:tabId', name: RouteNames.InitialPage, component: Stub },
      {
        path: '/:tabId/file',
        component: Stub,
        children: [{ path: ':path(.*)', name: RouteNames.File, component: Stub }],
      },
    ],
  });
  await router.push({ name: RouteNames.InitialPage, params: { tabId } });
  for (const path of paths) {
    await router.push({ name: RouteNames.File, params: { tabId, path } });
  }
  return router;
};

const createTab = async (id: string, paths: string[]): Promise<Tab> => ({
  id,
  title: id,
  paneId: 'pane',
  router: await createTabRouter(id, paths),
});

const createApi = (tabs: Tab[], dirtyUris: string[] = []): OrgNoteApi => {
  const tabsById = Object.fromEntries(tabs.map((tab) => [tab.id, tab]));
  const pane = shallowRef({ id: 'pane', activeTabId: tabs[0]?.id ?? '', tabs: shallowRef(tabsById) });
  const dirtyBuffer = { rawContent: new Uint8Array([1]), metadata: {} } as Buffer;
  const core = {
    usePane: () => ({ panes: { pane } }),
    useBuffers: () => ({
      getBufferByUri: (uri: string) => (dirtyUris.includes(uri) ? dirtyBuffer : undefined),
    }),
  };
  // SAFETY: the module under test only reads core.usePane().panes and core.useBuffers().
  return { core } as unknown as OrgNoteApi;
};

const deleted = (path: string): FileSystemChange => ({ type: 'delete', path });

const currentPath = (tab: Tab): unknown => tab.router.currentRoute.value.params.path;

const currentName = (tab: Tab): unknown => tab.router.currentRoute.value.name;

test('leaveDeletedFileTabs goes back to the previous note', async () => {
  const tab = await createTab('t1', ['notes/a.org', 'notes/b.org']);

  await leaveDeletedFileTabs(createApi([tab]), deleted('/notes/b.org'));

  await vi.waitFor(() => expect(currentPath(tab)).toBe('notes/a.org'));
});

test('leaveDeletedFileTabs goes back only once for a repeated delete event', async () => {
  const tab = await createTab('t1', ['notes/a.org', 'notes/b.org']);
  const api = createApi([tab]);

  await leaveDeletedFileTabs(api, deleted('/notes/b.org'));
  await leaveDeletedFileTabs(api, deleted('/notes/b.org'));

  await vi.waitFor(() => expect(currentPath(tab)).toBe('notes/a.org'));
});

test('leaveDeletedFileTabs leaves a previous note deleted while going back to it', async () => {
  const tab = await createTab('t1', ['notes/a.org', 'notes/b.org']);
  const api = createApi([tab]);

  await leaveDeletedFileTabs(api, deleted('/notes/b.org'));
  await leaveDeletedFileTabs(api, deleted('/notes/a.org'));

  await vi.waitFor(() => expect(currentName(tab)).toBe(RouteNames.InitialPage));
});

test('leaveDeletedFileTabs goes back to a previous note outside the deleted folder', async () => {
  const tab = await createTab('t1', ['other.org', 'notes/b.org']);

  await leaveDeletedFileTabs(createApi([tab]), deleted('/notes'));

  await vi.waitFor(() => expect(currentPath(tab)).toBe('other.org'));
});

test('leaveDeletedFileTabs shows the empty tab when there is no previous note', async () => {
  const tab = await createTab('t1', []);
  await tab.router.replace({ name: RouteNames.File, params: { tabId: 't1', path: 'notes/b.org' } });

  await leaveDeletedFileTabs(createApi([tab]), deleted('/notes/b.org'));

  expect(currentName(tab)).toBe(RouteNames.InitialPage);
});

test('leaveDeletedFileTabs goes back to the empty tab opened before the note', async () => {
  const tab = await createTab('t1', ['notes/a.org']);

  await leaveDeletedFileTabs(createApi([tab]), deleted('/notes/a.org'));

  await vi.waitFor(() => expect(currentName(tab)).toBe(RouteNames.InitialPage));
});

test('leaveDeletedFileTabs skips a previous note inside the deleted folder', async () => {
  const tab = await createTab('t1', ['notes/a.org', 'notes/b.org']);

  await leaveDeletedFileTabs(createApi([tab]), deleted('/notes'));

  expect(currentName(tab)).toBe(RouteNames.InitialPage);
});

test('leaveDeletedFileTabs leaves every tab showing the deleted note', async () => {
  const first = await createTab('t1', ['notes/a.org', 'notes/b.org']);
  const second = await createTab('t2', ['notes/b.org']);

  await leaveDeletedFileTabs(createApi([first, second]), deleted('/notes/b.org'));

  await vi.waitFor(() => expect(currentPath(first)).toBe('notes/a.org'));
  await vi.waitFor(() => expect(currentName(second)).toBe(RouteNames.InitialPage));
});

test('leaveDeletedFileTabs keeps a note with unsaved changes open', async () => {
  const tab = await createTab('t1', ['notes/a.org', 'notes/b.org']);

  await leaveDeletedFileTabs(createApi([tab], ['file://notes/b.org']), deleted('/notes/b.org'));

  expect(currentPath(tab)).toBe('notes/b.org');
});

test('leaveDeletedFileTabs ignores other files and non-delete changes', async () => {
  const tab = await createTab('t1', ['notes/a.org', 'notes/b.org']);
  const api = createApi([tab]);

  await leaveDeletedFileTabs(api, deleted('/notes/b.org.bak'));
  await leaveDeletedFileTabs(api, deleted('/note'));
  await leaveDeletedFileTabs(api, { type: 'modify', path: '/notes/b.org' });
  await leaveDeletedFileTabs(api, { type: 'rename', path: '/x.org', previousPath: '/notes/b.org' });

  expect(currentPath(tab)).toBe('notes/b.org');
});

test('leaveDeletedFileTabs keeps tabs on a file that is being renamed', async () => {
  const tab = await createTab('tab', ['/notes/previous.org', '/notes/deleted.org']);
  markRenaming('/notes/deleted.org');

  await leaveDeletedFileTabs(createApi([tab]), { type: 'delete', path: '/notes/deleted.org' });
  unmarkRenaming('/notes/deleted.org');
  await new Promise((resolve) => setTimeout(resolve, 50));

  expect(currentPath(tab)).toBe('/notes/deleted.org');
});
