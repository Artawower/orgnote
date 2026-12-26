import { flushPromises, mount } from '@vue/test-utils';
import { expect, test, vi } from 'vitest';
import { I18N, SyncReplanError, type ConflictReview } from 'orgnote-api';
import { EditorView } from '@codemirror/view';
import ConflictComparison from './ConflictComparison.vue';
import { SourceCodeEditor } from './SourceCodeEditor';

const mocks = vi.hoisted(() => ({
  resolveConflict: vi.fn(),
  inspectConflict: vi.fn(),
  close: vi.fn(),
}));
vi.mock('src/boot/api', () => ({
  api: {
    core: { useSync: () => mocks },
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
const render = (input = review) =>
  mount(ConflictComparison, {
    props: { review: input },
    global: {
      mocks: { $q: { screen: { lt: { md: true } } } },
      stubs: {
        ConfirmationModal: {
          props: ['resolver'],
          template: '<button @click="resolver(true)">confirm</button>',
        },
      },
    },
  });

test('ConflictComparison decorates both alternatives without markers and cancels without writing', async ({
  onTestFinished,
}) => {
  const wrapper = render();
  onTestFinished(() => wrapper.unmount());
  const panes = wrapper.findAll('.cm-content');
  expect(panes.map((p) => p.find('.difference').text())).toEqual(['old', 'new']);
  expect(
    panes.map((p) => EditorView.findFromDOM(p.element as HTMLElement)?.state.doc.toString()),
  ).toEqual(['old\n', 'new\n']);
  await wrapper
    .findAll('button')
    .find((b) => b.text() === I18N.CANCEL)!
    .trigger('click');
  expect(mocks.resolveConflict).not.toHaveBeenCalled();
  expect(mocks.close).toHaveBeenCalledOnce();
});

test('ConflictComparison retains a stale draft across refresh and preserves CRLF', async ({
  onTestFinished,
}) => {
  const wrapper = render();
  onTestFinished(() => wrapper.unmount());
  const click = (label: string) =>
    wrapper
      .findAll('button')
      .find((b) => b.text() === label)!
      .trigger('click');
  await click(I18N.SYNC_DRAFT);
  const draft = wrapper.findAllComponents(SourceCodeEditor).at(-1)!;
  draft.vm.$emit('update:modelValue', 'draft\n');
  mocks.resolveConflict.mockRejectedValueOnce(new SyncReplanError());
  await click(I18N.SYNC_APPLY_DRAFT);
  await click('confirm');
  await flushPromises();
  expect(mocks.resolveConflict).toHaveBeenCalledWith(
    expect.objectContaining({ draft: bytes('draft\r\n') }),
  );
  expect(wrapper.text()).toContain(I18N.SYNC_REFRESH);
  mocks.inspectConflict.mockResolvedValueOnce({ ...review, token: 'next' });
  await click(I18N.REFRESH);
  await flushPromises();
  expect(draft.props('modelValue')).toBe('draft\n');
});

test('ConflictComparison shows the surviving edit next to a deletion', ({ onTestFinished }) => {
  const wrapper = render({ ...review, text: false, remote: undefined });
  onTestFinished(() => wrapper.unmount());
  expect(wrapper.get('.cm-content').text()).toContain('old');
  expect(wrapper.text()).toContain(I18N.SYNC_REMOVED);
  expect(wrapper.text()).not.toContain(I18N.SYNC_DRAFT);
});
