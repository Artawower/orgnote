import { beforeAll, expect, test } from 'vitest';
import { formatOrgTreeLines, initParserSync, OrgNode, NodeType, parseOrg, parseOrgWithMeta } from '../index';
import { readParserWasm } from './wasm-bytes';

beforeAll(() => initParserSync(readParserWasm()));

const formatOrgTree = (root: OrgNode): string =>
  formatOrgTreeLines(root)
    .map(({ text }) => `${text}\n`)
    .join('');

test('formatOrgTreeLines prints every node with its range, indented by depth in text order', () => {
  const output = formatOrgTree(parseOrg('* Fake\nbody\n'));
  const lines = output.split('\n');

  expect(lines[0]).toBe('root [0-12]');
  expect(lines[1]).toBe('  headline [0-12]');
  expect(output).toContain('      :level 1:');
  expect(output.indexOf('title [')).toBeLessThan(output.indexOf('section ['));
  expect(output).toContain('("Fake")');
});

test('formatOrgTreeLines prints checkbox, list order and root metadata attributes', () => {
  const output = formatOrgTree(parseOrgWithMeta('#+TITLE: Fake note\n- [X] done\n'));

  expect(output).toContain(':title Fake note:');
  expect(output).toContain(':checked:');
  expect(output).toContain(':unordered:');
});

test('formatOrgTreeLines leaves newline values out and quotes other values', () => {
  const root = new OrgNode({ type: NodeType.Root, start: 0, end: 3 });
  root.addChild(new OrgNode({ type: NodeType.Text, value: 'a"b', start: 0, end: 3 }));
  root.addChild(new OrgNode({ type: NodeType.NewLine, value: '\n', start: 3, end: 4 }));

  const output = formatOrgTree(root);

  expect(output).toContain('text [0-3] ("a\\"b")');
  expect(output).toMatch(/newLine \[3-4\]\n/);
});

const DEPTH = 2000;

const chainOfDepth = (depth: number): OrgNode => {
  const root = new OrgNode({ type: NodeType.Root });
  let parent = root;
  Array.from({ length: depth }).forEach(() => {
    parent = parent.addChild(new OrgNode({ type: NodeType.Section }));
  });
  parent.addChild(new OrgNode({ type: NodeType.Text, value: 'deepest' }));
  return root;
};

test('formatOrgTreeLines prints the deepest leaf of a 2,000-level tree at its depth', () => {
  const lines = formatOrgTree(chainOfDepth(DEPTH)).trimEnd().split('\n');

  expect(lines).toHaveLength(DEPTH + 2);
  expect(lines.at(-1)).toBe(`${'  '.repeat(DEPTH + 1)}text [0-7] ("deepest")`);
});

test('formatOrgTreeLines marks the header line of each node', () => {
  const root = parseOrg('* Fake\n');
  const headline = root.children[0]!;
  const lines = formatOrgTreeLines(root).filter(({ node }) => node === headline);

  expect(lines.map(({ isHeader }) => isHeader)).toEqual([true, false]);
  expect(lines[0]?.text).toBe('  headline [0-7]');
});
