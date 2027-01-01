import { DOMWrapper, enableAutoUnmount, flushPromises, mount } from '@vue/test-utils';
import { afterEach, expect, test, vi } from 'vitest';
import { I18N, SyncReplanError, type ConflictReview } from 'orgnote-api';
import { EditorView } from '@codemirror/view';
import { createPinia, setActivePinia } from 'pinia';
import { nextTick, ref } from 'vue';
import { useModalStore } from 'src/stores/modal';
import ModalContainer from './ModalContainer.vue';
import ConflictComparison from './ConflictComparison.vue';

const mocks = vi.hoisted(() => ({
  resolveConflict: vi.fn(),
  inspectConflict: vi.fn(),
  notify: vi.fn(),
}));
vi.mock('src/boot/api', () => ({
  api: {
    core: {
      useSync: () => mocks,
      useNotifications: () => mocks,
      useKeybindings: () => ({ pushContext: vi.fn(), popContext: vi.fn() }),
    },
    ui: {
      useTheme: () => ({ isDark: false }),
      useModal: () => useModalStore(),
      useContextMenu: () => ({}),
      useScreenDetection: () => ({ desktopBelow: ref(true) }),
    },
  },
}));
vi.mock('src/stores/command', () => ({ useCommandsStore: () => ({}) }));
vi.mock('src/stores/notifications', () => ({ useNotificationsStore: () => mocks }));
vi.mock('vue-i18n', () => ({ useI18n: () => ({ t: (key: string) => key }) }));
vi.mock('src/boot/report', () => ({ reporter: { reportError: vi.fn() } }));

enableAutoUnmount(afterEach);

const bytes = (s: string) => new TextEncoder().encode(s);
const review: ConflictReview = {
  id: 'one',
  binding: 'test',
  path: '/note.org',
  version: 2,
  remoteHash: 'remote',
  replica: false,
  offline: false,
  decided: false,
  text: true,
  token: 'token',
  local: bytes('old\r\n'),
  remote: bytes('new\r\n'),
};

const render = async (input: ConflictReview = review) => {
  const pinia = createPinia();
  setActivePinia(pinia);
  void useModalStore().open(ConflictComparison, {
    title: I18N.REVIEW_CONFLICTS,
    noBodyPadding: true,
    modalProps: { review: input },
  });
  mount(ModalContainer, {
    global: {
      plugins: [pinia],
      stubs: {
        ConfirmationModal: {
          props: ['resolver'],
          template: '<button class="confirm" @click="resolver(true)">confirm</button>',
        },
      },
    },
  });
  await nextTick();
  return new DOMWrapper(document.body);
};

const openActions = (wrapper: DOMWrapper<HTMLElement>) =>
  wrapper.get(`button[aria-label="${I18N.OPEN_FILE_ACTIONS}"]`).trigger('click');
const menuItems = (wrapper: DOMWrapper<HTMLElement>) => wrapper.findAll('.context-menu-item');
const clickItem = async (wrapper: DOMWrapper<HTMLElement>, label: string) => {
  await openActions(wrapper);
  await menuItems(wrapper)
    .find((item) => item.text() === label)!
    .trigger('click');
};
const clickChunk = (wrapper: DOMWrapper<HTMLElement>, label: string) =>
  wrapper
    .findAll('.cm-chunkButtons button')
    .find((button) => button.text() === label)!
    .trigger('click');
const editorText = (wrapper: DOMWrapper<HTMLElement>) =>
  EditorView.findFromDOM(wrapper.get('.cm-editor').element as HTMLElement)?.state.doc.toString();
const itemLabels = (wrapper: DOMWrapper<HTMLElement>) => menuItems(wrapper).map((i) => i.text());

test('ConflictComparison keeps the edited diff when dismissing the header menu', async () => {
  const wrapper = await render({ ...review, path: '/folder/MyNote.org' });
  expect(wrapper.get('.modal-header h1').text()).toBe('MyNote.org');
  expect(wrapper.get('.modal-header button').attributes('aria-label')).toBe(I18N.OPEN_FILE_ACTIONS);
  expect(menuItems(wrapper)).toHaveLength(0);
  await clickChunk(wrapper, I18N.SYNC_USE_REMOTE_CHANGE);
  await openActions(wrapper);
  expect(wrapper.find('.modal-panel.position-bottom').exists()).toBe(true);
  expect(itemLabels(wrapper)).toContain(I18N.SYNC_SAVE_RESULT);
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
  await nextTick();
  expect(menuItems(wrapper)).toHaveLength(0);
  expect(editorText(wrapper)).toBe('new\n');
});

test('ConflictComparison disables resolution actions offline', async () => {
  const wrapper = await render({ ...review, offline: true });
  await openActions(wrapper);
  const item = wrapper.get('.context-menu-item');
  expect(item.attributes('aria-disabled')).toBe('true');
  await item.trigger('click');
  expect(wrapper.find('.confirm').exists()).toBe(false);
  expect(itemLabels(wrapper)).toContain(I18N.REFRESH);
});

test('ConflictComparison limits inline choices to the labelled block without publishing', async () => {
  const wrapper = await render({
    ...review,
    local: bytes('A\nb\nc\nd\nE\n'),
    remote: bytes('a\nb\nc\nd\ne\n'),
  });
  const blocks = wrapper.findAll('.cm-chunkButtons');
  expect(blocks).toHaveLength(2);
  expect(wrapper.get('.cm-chunkButtons').text()).toContain(I18N.SYNC_THIS_BLOCK);

  await clickChunk(wrapper, I18N.SYNC_USE_REMOTE_CHANGE);
  expect(editorText(wrapper)).toBe('a\nb\nc\nd\nE\n');
  expect(wrapper.findAll('.cm-chunkButtons')).toHaveLength(1);

  await clickChunk(wrapper, I18N.SYNC_USE_LOCAL_CHANGE);
  expect(editorText(wrapper)).toBe('a\nb\nc\nd\nE\n');
  expect(wrapper.findAll('.cm-chunkButtons')).toHaveLength(0);
  expect(mocks.resolveConflict).not.toHaveBeenCalled();
});

test('ConflictComparison saves the merged result after taking a server block', async () => {
  const wrapper = await render();
  mocks.resolveConflict.mockResolvedValueOnce(undefined);

  await clickChunk(wrapper, I18N.SYNC_USE_REMOTE_CHANGE);
  await clickItem(wrapper, I18N.SYNC_SAVE_RESULT);
  await wrapper.get('.confirm').trigger('click');
  await flushPromises();

  expect(mocks.resolveConflict).toHaveBeenCalledWith({
    id: 'one',
    token: 'token',
    choice: 'manual',
    draft: bytes('new\r\n'),
  });
  expect(wrapper.find('.conflict-review').exists()).toBe(false);
});

test('ConflictComparison shows one diff with both sides and cancels without writing', async () => {
  const wrapper = await render();

  expect(wrapper.findAll('.cm-editor')).toHaveLength(1);
  expect(wrapper.get('.cm-deletedChunk').text()).toContain('new');
  expect(editorText(wrapper)).toBe('old\n');
  await clickItem(wrapper, I18N.CANCEL);

  expect(mocks.resolveConflict).not.toHaveBeenCalled();
  expect(wrapper.find('.conflict-review').exists()).toBe(false);
});

test('ConflictComparison keeps the merged result across a refresh after a stale save', async () => {
  const wrapper = await render();
  mocks.resolveConflict.mockRejectedValueOnce(new SyncReplanError());

  await clickChunk(wrapper, I18N.SYNC_USE_REMOTE_CHANGE);
  await clickItem(wrapper, I18N.SYNC_SAVE_RESULT);
  await wrapper.get('.confirm').trigger('click');
  await flushPromises();
  expect(wrapper.text()).toContain(I18N.SYNC_REFRESH);
  mocks.inspectConflict.mockResolvedValueOnce({ ...review, token: 'next' });
  await openActions(wrapper);
  expect(wrapper.get('.context-menu-item').attributes('aria-disabled')).toBe('true');
  await menuItems(wrapper).find((item) => item.text() === I18N.REFRESH)!.trigger('click');
  await flushPromises();

  expect(editorText(wrapper)).toBe('new\n');
});

test('ConflictComparison applies changes that do not overlap and leaves none', async () => {
  const wrapper = await render({
    ...review,
    base: bytes('a\nb\nc\nd\ne\n'),
    local: bytes('A\nb\nc\nd\ne\n'),
    remote: bytes('a\nb\nc\nd\nE\n'),
  });
  await flushPromises();

  await clickItem(wrapper, I18N.SYNC_APPLY_NON_OVERLAPPING);

  expect(menuItems(wrapper)).toHaveLength(0);
  expect(editorText(wrapper)).toBe('A\nb\nc\nd\nE\n');
  expect(wrapper.text()).toContain(`${I18N.SYNC_DIFFERENCES_LEFT}: 0`);
});

test.each(['base\n', ''])(
  'ConflictComparison offers non-overlapping changes once a direct edit restores the base %j',
  async (ancestor) => {
    const wrapper = await render({
      ...review,
      base: bytes(ancestor),
      local: bytes('mine\n'),
      remote: bytes('theirs\n'),
    });
    await flushPromises();
    await openActions(wrapper);
    expect(itemLabels(wrapper)).not.toContain(I18N.SYNC_APPLY_NON_OVERLAPPING);

    useModalStore().close();
    await flushPromises();
    const view = EditorView.findFromDOM(wrapper.get('.cm-editor').element as HTMLElement)!;
    view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: ancestor } });
    await flushPromises();

    await openActions(wrapper);
    expect(itemLabels(wrapper)).toContain(I18N.SYNC_APPLY_NON_OVERLAPPING);
  },
);

test('ConflictComparison ignores block choices while a resolution is saving', async () => {
  const wrapper = await render();
  mocks.resolveConflict.mockReturnValueOnce(new Promise(() => undefined));

  await clickItem(wrapper, I18N.SYNC_SAVE_RESULT);
  await wrapper.get('.confirm').trigger('click');
  await clickChunk(wrapper, I18N.SYNC_USE_REMOTE_CHANGE);

  expect(editorText(wrapper)).toBe('old\n');
});

test('ConflictComparison offers whole versions only next to a deletion', async () => {
  const wrapper = await render({ ...review, text: false, remote: undefined });

  expect(wrapper.get('.cm-content').text()).toContain('old');
  expect(wrapper.text()).toContain(I18N.SYNC_REMOVED);
  await openActions(wrapper);
  expect(itemLabels(wrapper)).toEqual([
    I18N.SYNC_USE_LOCAL,
    I18N.SYNC_USE_REMOTE,
    I18N.REFRESH,
    I18N.CANCEL,
  ]);
});

test('ConflictComparison only adopts the server version once another device decided', async () => {
  const wrapper = await render({ ...review, decided: true });

  expect(wrapper.findAll('.cm-chunkButtons button')).toHaveLength(0);
  await openActions(wrapper);
  expect(itemLabels(wrapper)).toEqual([I18N.SYNC_USE_REMOTE, I18N.REFRESH, I18N.CANCEL]);
});
