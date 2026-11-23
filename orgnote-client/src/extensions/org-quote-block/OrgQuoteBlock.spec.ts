import { defineComponent } from 'vue';
import { mount } from '@vue/test-utils';
import { expect, test, vi } from 'vitest';
import { NodeType, parseOrg, type OrgNode } from 'orgnote-api/parser';
import OrgQuoteBlock from './OrgQuoteBlock.vue';

vi.mock('src/components/ContextMenu.vue', () => ({
  default: defineComponent({
    name: 'ContextMenuStub',
    template: '<div class="context-menu-stub"><slot /></div>',
  }),
}));

vi.mock('src/composables/use-internal-link-handler', () => ({
  useInternalLinkHandler: () => ({ handleClick: vi.fn(), handleFileLink: vi.fn() }),
}));

const parseQuoteBlock = (body: string): OrgNode => {
  const quote = parseOrg(`#+begin_quote\n${body}\n#+end_quote\n`).children.find((node) =>
    node.is(NodeType.QuoteBlock),
  );
  if (!quote) throw new Error('No quote block');
  return quote;
};

test('OrgQuoteBlock renders inline markup instead of its markers', () => {
  const wrapper = mount(OrgQuoteBlock, {
    props: { node: parseQuoteBlock('Fake *bold* and /slanted/ words') },
  });

  expect(wrapper.find('b').text()).toBe('bold');
  expect(wrapper.find('i').text()).toBe('slanted');
  expect(wrapper.text()).not.toContain('*bold*');
});

test('OrgQuoteBlock renders links with their names', () => {
  const wrapper = mount(OrgQuoteBlock, {
    props: { node: parseQuoteBlock('See [[https://example.com][the example]] here') },
  });
  const link = wrapper.find('a');

  expect(link.text()).toBe('the example');
  expect(link.attributes('href')).toBe('https://example.com');
  expect(wrapper.text()).not.toContain('[[');
});

test('OrgQuoteBlock keeps plain text', () => {
  const wrapper = mount(OrgQuoteBlock, { props: { node: parseQuoteBlock('Just fake text') } });

  expect(wrapper.text()).toBe('Just fake text');
});

test('OrgQuoteBlock reads the current node from nodeGetter', () => {
  const current = parseQuoteBlock('Newer *text*');
  const wrapper = mount(OrgQuoteBlock, {
    props: { node: parseQuoteBlock('Older'), nodeGetter: () => current },
  });

  expect(wrapper.find('b').text()).toBe('text');
});

test('OrgQuoteBlock keeps line breaks between quote lines', () => {
  const wrapper = mount(OrgQuoteBlock, { props: { node: parseQuoteBlock('first line\nsecond line') } });

  expect(wrapper.findAll('br')).toHaveLength(1);
  expect(wrapper.text()).toBe('first linesecond line');
});
