import { flushPromises, mount, type VueWrapper } from '@vue/test-utils';
import { expect, test, vi } from 'vitest';
import { I18N, SyncReplanError, type ConflictReview } from 'orgnote-api';
import { EditorView } from '@codemirror/view';
import ConflictComparison from './ConflictComparison.vue';

const mocks = vi.hoisted(() => ({
  resolveConflict: vi.fn(),
  inspectConflict: vi.fn(),
  close: vi.fn(),
  notify: vi.fn(),
}));
vi.mock('src/boot/api', () => ({
  api: {
    core: { useSync: () => mocks, useNotifications: () => mocks },
    ui: { useTheme: () => ({ isDark: false }), useModal: () => mocks },
  },
}));
vi.mock('vue-i18n', () => ({ useI18n: () => ({ t: (key: string) => key }) }));
vi.mock('src/boot/report', () => ({ reporter: { reportError: vi.fn() } }));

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

const render = (input: ConflictReview = review) =>
  mount(ConflictComparison, {
    props: { review: input },
    global: {
      stubs: {
        ConfirmationModal: {
          props: ['resolver'],
          template: '<button class="confirm" @click="resolver(true)">confirm</button>',
        },
      },
    },
  });

const clickItem = (wrapper: VueWrapper, label: string) =>
  wrapper
    .findAll('.menu-item')
    .find((item) => item.text() === label)!
    .trigger('click');
const clickChunk = (wrapper: VueWrapper, label: string) =>
  wrapper
    .findAll('.cm-chunkButtons button')
    .find((button) => button.text() === label)!
    .trigger('click');
const editorText = (wrapper: VueWrapper) =>
  EditorView.findFromDOM(wrapper.get('.cm-editor').element as HTMLElement)?.state.doc.toString();
const itemLabels = (wrapper: VueWrapper) => wrapper.findAll('.menu-item').map((i) => i.text());

test('ConflictComparison saves the merged result after taking a server block', async ({
  onTestFinished,
}) => {
  const wrapper = render();
  onTestFinished(() => wrapper.unmount());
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
  expect(mocks.close).toHaveBeenCalled();
});

test('ConflictComparison shows one diff with both sides and cancels without writing', async ({
  onTestFinished,
}) => {
  const wrapper = render();
  onTestFinished(() => wrapper.unmount());

  expect(wrapper.findAll('.cm-editor')).toHaveLength(1);
  expect(wrapper.get('.cm-deletedChunk').text()).toContain('new');
  expect(editorText(wrapper)).toBe('old\n');
  await clickItem(wrapper, I18N.CANCEL);

  expect(mocks.resolveConflict).not.toHaveBeenCalled();
  expect(mocks.close).toHaveBeenCalled();
});

test('ConflictComparison keeps the merged result across a refresh after a stale save', async ({
  onTestFinished,
}) => {
  const wrapper = render();
  onTestFinished(() => wrapper.unmount());
  mocks.resolveConflict.mockRejectedValueOnce(new SyncReplanError());

  await clickChunk(wrapper, I18N.SYNC_USE_REMOTE_CHANGE);
  await clickItem(wrapper, I18N.SYNC_SAVE_RESULT);
  await wrapper.get('.confirm').trigger('click');
  await flushPromises();
  expect(wrapper.text()).toContain(I18N.SYNC_REFRESH);
  mocks.inspectConflict.mockResolvedValueOnce({ ...review, token: 'next' });
  await clickItem(wrapper, I18N.REFRESH);
  await flushPromises();

  expect(editorText(wrapper)).toBe('new\n');
});

test('ConflictComparison applies changes that do not overlap and leaves none', async ({
  onTestFinished,
}) => {
  const wrapper = render({
    ...review,
    base: bytes('a\nb\nc\nd\ne\n'),
    local: bytes('A\nb\nc\nd\ne\n'),
    remote: bytes('a\nb\nc\nd\nE\n'),
  });
  onTestFinished(() => wrapper.unmount());
  await flushPromises();

  await clickItem(wrapper, I18N.SYNC_APPLY_NON_OVERLAPPING);

  expect(editorText(wrapper)).toBe('A\nb\nc\nd\nE\n');
  expect(wrapper.text()).toContain(`${I18N.SYNC_DIFFERENCES_LEFT}: 0`);
});

test.each(['base\n', ''])(
  'ConflictComparison offers non-overlapping changes once a direct edit restores the base %j',
  async (ancestor) => {
    const wrapper = render({
      ...review,
      base: bytes(ancestor),
      local: bytes('mine\n'),
      remote: bytes('theirs\n'),
    });
    await flushPromises();
    expect(itemLabels(wrapper)).not.toContain(I18N.SYNC_APPLY_NON_OVERLAPPING);

    const view = EditorView.findFromDOM(wrapper.get('.cm-editor').element as HTMLElement)!;
    view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: ancestor } });
    await flushPromises();

    expect(itemLabels(wrapper)).toContain(I18N.SYNC_APPLY_NON_OVERLAPPING);
    wrapper.unmount();
  },
);

test('ConflictComparison ignores block choices while a resolution is saving', async ({
  onTestFinished,
}) => {
  const wrapper = render();
  onTestFinished(() => wrapper.unmount());
  mocks.resolveConflict.mockReturnValueOnce(new Promise(() => undefined));

  await clickItem(wrapper, I18N.SYNC_SAVE_RESULT);
  await wrapper.get('.confirm').trigger('click');
  await clickChunk(wrapper, I18N.SYNC_USE_REMOTE_CHANGE);

  expect(editorText(wrapper)).toBe('old\n');
});

test('ConflictComparison offers whole versions only next to a deletion', ({ onTestFinished }) => {
  const wrapper = render({ ...review, text: false, remote: undefined });
  onTestFinished(() => wrapper.unmount());

  expect(wrapper.get('.cm-content').text()).toContain('old');
  expect(wrapper.text()).toContain(I18N.SYNC_REMOVED);
  expect(itemLabels(wrapper)).toEqual([
    I18N.SYNC_USE_LOCAL,
    I18N.SYNC_USE_REMOTE,
    I18N.REFRESH,
    I18N.CANCEL,
  ]);
});

test('ConflictComparison only adopts the server version once another device decided', ({
  onTestFinished,
}) => {
  const wrapper = render({ ...review, decided: true });
  onTestFinished(() => wrapper.unmount());

  expect(wrapper.findAll('.cm-chunkButtons button')).toHaveLength(0);
  expect(itemLabels(wrapper)).toEqual([I18N.SYNC_USE_REMOTE, I18N.REFRESH, I18N.CANCEL]);
});
