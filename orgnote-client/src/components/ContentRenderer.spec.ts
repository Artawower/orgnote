import { mount } from '@vue/test-utils';
import { expect, test } from 'vitest';
import { parseOrg, type OrgNode } from 'orgnote-api/parser';
import ContentRenderer from './ContentRenderer.vue';

const paragraphOf = (text: string): OrgNode => parseOrg(text).children[0]!;

const render = (text: string): string => mount(ContentRenderer, { props: { node: paragraphOf(text) } }).html();

test('ContentRenderer renders a line break as one break before the next line', () => {
  const html = render('first\\\\\nsecond\n');

  expect(html.match(/<br>/g)).toHaveLength(1);
  expect(html.indexOf('first')).toBeLessThan(html.indexOf('<br>'));
  expect(html.indexOf('<br>')).toBeLessThan(html.indexOf('second'));
  expect(html).not.toContain('\\\\');
});

test('ContentRenderer keeps a plain newline as a break', () => {
  expect(render('first\nsecond\n').match(/<br>/g)).toHaveLength(1);
});

test.each(['\\(x\\)', '\\[x\\]', '$x$', '$$x$$', '\\begin{align*}'])(
  'ContentRenderer shows the source of the latex fragment %s',
  (fragment) => {
    expect(render(`see ${fragment} here\n`)).toContain(fragment);
  },
);

test('ContentRenderer renders one break for a line break before a CRLF line ending', () => {
  expect(render('first\\\\\r\nsecond\n').match(/<br>/g)).toHaveLength(1);
});

test('ContentRenderer renders one break for a line break followed by trailing spaces', () => {
  expect(render('first\\\\  \nsecond\n').match(/<br>/g)).toHaveLength(1);
});

test('ContentRenderer updates the breaks when a mounted preview gets a new node', async () => {
  const wrapper = mount(ContentRenderer, { props: { node: paragraphOf('first \\\\\nsecond\n') } });
  const breaks = (): number => (wrapper.html().match(/<br>/g) ?? []).length;
  expect(breaks()).toBe(1);

  await wrapper.setProps({ node: paragraphOf('first \\alpha\nsecond\n') });
  expect(breaks()).toBe(1);

  await wrapper.setProps({ node: paragraphOf('first \\\\\nsecond\n') });
  expect(breaks()).toBe(1);
});
