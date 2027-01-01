import { StateEffect } from '@codemirror/state';
import { Decoration, EditorView } from '@codemirror/view';
import { mount } from '@vue/test-utils';
import { DefaultCommands, type ManualMenuAction } from 'orgnote-api';
import { ref } from 'vue';
import { NodeType, type OrgNode, parseOrg, walkTree } from 'orgnote-api/parser';
import { afterEach, assert, expect, test, vi } from 'vitest';
import { OrgInlineWidget } from 'src/utils/org-editor/widgets/org-inline-widget';
import OrgTags from './OrgTags.vue';

const execute = vi.fn();
const open = vi.fn<
  (_component: unknown, options: { modalProps: { actions: ManualMenuAction[] } }) => void
>();
let view: EditorView;

vi.mock('vue-i18n', () => ({ useI18n: () => ({ t: (key: string) => key }) }));

vi.mock('src/boot/api', () => ({
  api: {
    ui: {
      useContextMenu: () => ({}),
      useScreenDetection: () => ({ desktopBelow: ref(true) }),
      useModal: () => ({ open }),
    },
    core: {
      useCommands: () => ({ execute }),
      useEditor: () => ({ activeContext: { editorViewGetter: () => view } }),
    },
  },
}));

afterEach(() => {
  view.destroy();
  vi.useRealTimers();
  vi.clearAllMocks();
});

const findTagList = (root: OrgNode) => {
  let tags: OrgNode | undefined;
  walkTree(root, (node) => {
    if (node.is(NodeType.TagList)) tags = node;
    return Boolean(tags);
  });
  assert(tags);
  return tags;
};

const renderTags = (doc: string, readonly = false) => {
  const root = parseOrg(doc);
  const tags = findTagList(root);
  view = new EditorView({ doc });
  const widget = new OrgInlineWidget(view, tags, {
    id: 'inline-tag-list',
    decorationType: 'replace',
    widgetBuilder: ({ wrap, orgNode, editorView }) => {
      const wrapper = mount(OrgTags, {
        attachTo: wrap,
        props: { node: orgNode, editorView, readonly },
        global: { stubs: { AnimationWrapper: true } },
      });
      return { destroy: () => wrapper.unmount() };
    },
  }, () => root, readonly);
  const range = Decoration.replace({ widget }).range(tags.start, tags.end);
  const decorations = EditorView.decorations.of(Decoration.set(range));
  view.dispatch({ effects: StateEffect.appendConfig.of(decorations) });
  const tag = view.dom.querySelector<HTMLElement>('.org-tag');
  assert(tag);
  return tag;
};

test('OrgTags searches instead of editing when a tag is clicked', () => {
  renderTags('#+FILETAGS: :work:').click();
  expect(execute).toHaveBeenCalledExactlyOnceWith(DefaultCommands.SEARCH, { searchText: 'work' });
});

test('OrgTags opens the file tag picker from the plus button', () => {
  renderTags('#+FILETAGS: :work:');
  view.dom.querySelector<HTMLElement>('button[aria-label="Edit tags"]')?.click();
  expect(execute).toHaveBeenCalledExactlyOnceWith(DefaultCommands.EDITOR_INSERT_TAG, {
    headlineTagPosition: undefined,
  });
});

test('OrgTags edits the clicked heading through the context menu instead of using the cursor', () => {
  const doc = '* First\n* Second :work:';
  renderTags(doc).dispatchEvent(new MouseEvent('contextmenu', { bubbles: true }));
  const action = open.mock.calls[0]?.[1].modalProps.actions[0];
  assert(action);
  expect(action.title).toBe('Edit tags');
  action.handler(undefined);
  expect(execute).toHaveBeenCalledExactlyOnceWith(DefaultCommands.EDITOR_INSERT_TAG, {
    headlineTagPosition: doc.indexOf(':work:'),
  });
});

test('OrgTags opens the menu on long press without triggering search', () => {
  vi.useFakeTimers();
  const tag = renderTags('* Heading :work:');
  const pointer = { bubbles: true, pointerId: 1, pointerType: 'touch' };
  tag.dispatchEvent(new PointerEvent('pointerdown', pointer));
  vi.advanceTimersByTime(300);
  document.dispatchEvent(new PointerEvent('pointerup', pointer));
  expect(open).toHaveBeenCalledOnce();
  expect(execute).not.toHaveBeenCalled();
});

test('OrgTags keeps read-only tags searchable without editing controls', () => {
  const tag = renderTags('#+FILETAGS: :work:', true);
  tag.click();
  expect(execute).toHaveBeenCalledExactlyOnceWith(DefaultCommands.SEARCH, { searchText: 'work' });
  expect(view.dom.querySelector('.edit-tags, .context-menu-trigger')).toBeNull();
});
