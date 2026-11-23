import { defineComponent } from 'vue';
import { mount } from '@vue/test-utils';
import { beforeEach, expect, test, vi } from 'vitest';
import { NodeType, parseOrg, walkTree, type OrgNode } from 'orgnote-api/parser';
import type { EditorView } from '@codemirror/view';
import OrgLink from './OrgLink.vue';

const { mockHandleClick, mockHandleFileLink, mockHandleHeadingLink } = vi.hoisted(() => ({
  mockHandleClick: vi.fn(),
  mockHandleFileLink: vi.fn(),
  mockHandleHeadingLink: vi.fn(),
}));

vi.mock('src/components/ContextMenu.vue', () => ({
  default: defineComponent({
    name: 'ContextMenuStub',
    props: {
      group: { type: String, required: true },
      data: { type: Object, required: true },
    },
    template: '<div class="context-menu-stub"><slot /></div>',
  }),
}));

vi.mock('src/composables/use-internal-link-handler', () => ({
  useInternalLinkHandler: () => ({
    handleClick: mockHandleClick,
    handleFileLink: mockHandleFileLink,
    handleHeadingLink: mockHandleHeadingLink,
  }),
}));

const parseLinkNode = (source: string): OrgNode => {
  let link: OrgNode | undefined;
  walkTree(parseOrg(source), (node) => {
    if (node.isNot(NodeType.Link)) return false;
    link = node;
    return true;
  });
  if (!link) throw new Error(`No link in ${source}`);
  return link;
};

beforeEach(() => {
  vi.clearAllMocks();
});

test('OrgLink exposes the original Org source to its context menu', () => {
  const wrapper = mount(OrgLink, {
    props: { node: parseLinkNode('[[id:abc][Title]]') },
  });
  const contextMenu = wrapper.findComponent({ name: 'ContextMenuStub' });

  expect(contextMenu.props('group')).toBe('org-link');
  expect(contextMenu.props('data')).toEqual({
    kind: 'org',
    target: 'id:abc',
    title: 'Title',
  });
});

test('OrgLink renders external links with the external context group', () => {
  const wrapper = mount(OrgLink, {
    props: {
      node: parseLinkNode('[[https://example.com][Example]]'),
    },
  });
  const link = wrapper.find('a');

  expect(wrapper.findComponent({ name: 'ContextMenuStub' }).props('group')).toBe('external-link');
  expect(link.attributes('href')).toBe('https://example.com');
  expect(link.attributes('target')).toBe('_blank');
});

test('OrgLink renders heading links as app-handled links without new tab', () => {
  const wrapper = mount(OrgLink, {
    props: { node: parseLinkNode('[[*Heading]]') },
  });
  const link = wrapper.find('a');

  expect(link.attributes('href')).toBe('#');
  expect(link.attributes('target')).toBeUndefined();
});

test('OrgLink navigates to heading on click instead of following href', async () => {
  const wrapper = mount(OrgLink, {
    props: { node: parseLinkNode('[[*Heading]]') },
  });
  const clickEvent = new MouseEvent('click', { cancelable: true, bubbles: true });

  wrapper.find('a').element.dispatchEvent(clickEvent);
  await wrapper.vm.$nextTick();

  expect(clickEvent.defaultPrevented).toBe(true);
  expect(mockHandleHeadingLink).toHaveBeenCalledWith('*Heading', {
    editorView: undefined,
    rootNode: undefined,
  });
  expect(mockHandleClick).not.toHaveBeenCalled();
  expect(mockHandleFileLink).not.toHaveBeenCalled();
});

test('OrgLink passes its own editor view and document to heading navigation', async () => {
  const editorView = { id: 'widget-view' } as unknown as EditorView;
  const rootNode = { id: 'widget-root' } as unknown as OrgNode;
  const wrapper = mount(OrgLink, {
    props: {
      node: parseLinkNode('[[*Heading]]'),
      editorView,
      rootNodeSrc: () => rootNode,
    },
  });

  await wrapper.find('a').trigger('click');

  expect(mockHandleHeadingLink).toHaveBeenCalledWith('*Heading', { editorView, rootNode });
});

test('OrgLink shows copy-only context menu for heading links', () => {
  const wrapper = mount(OrgLink, {
    props: { node: parseLinkNode('[[*Heading]]') },
  });
  const contextMenu = wrapper.findComponent({ name: 'ContextMenuStub' });

  expect(contextMenu.props('group')).toBe('external-link');
  expect(contextMenu.props('data')).toEqual({ kind: 'org', target: '*Heading', title: '*Heading' });
});
