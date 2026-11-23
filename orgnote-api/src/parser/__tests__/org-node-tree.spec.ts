import { beforeAll, expect, test } from 'vitest';
import type { OrgNode } from '../index';
import {
  findParent,
  initParserSync,
  NodeType,
  parseOrg,
  walkThroughParents,
  walkTree,
} from '../index';
import { readParserWasm } from './wasm-bytes';

beforeAll(() => initParserSync(readParserWasm()));

const findFirst = (root: OrgNode, type: NodeType): OrgNode => {
  let found: OrgNode | undefined;
  walkTree(root, (node) => {
    if (node.isNot(type)) return false;
    found = node;
    return true;
  });
  if (!found) throw new Error(`No ${type} node`);
  return found;
};

test('walkThroughParents visits ancestors nearest first', () => {
  const bold = findFirst(parseOrg('* Head *bold*\n'), NodeType.Bold);
  const types: NodeType[] = [];
  walkThroughParents(bold, (parent) => void types.push(parent.type));

  expect(types).toEqual([NodeType.Title, NodeType.Headline, NodeType.Root]);
});

test('walkThroughParents stops when the callback returns true', () => {
  const bold = findFirst(parseOrg('* Head *bold*\n'), NodeType.Bold);
  const types: NodeType[] = [];
  walkThroughParents(bold, (parent) => {
    types.push(parent.type);
    return parent.is(NodeType.Headline);
  });

  expect(types).toEqual([NodeType.Title, NodeType.Headline]);
});

test('walkThroughParents does nothing for the root', () => {
  const visited: OrgNode[] = [];
  walkThroughParents(parseOrg('text'), (parent) => void visited.push(parent));

  expect(visited).toEqual([]);
});

test('findParent returns the nearest matching ancestor', () => {
  const bold = findFirst(parseOrg('* Head *bold*\n'), NodeType.Bold);

  expect(findParent(bold, (node) => node.is(NodeType.Headline))?.level).toBe(1);
});

test('findParent returns undefined when no ancestor matches', () => {
  const bold = findFirst(parseOrg('*bold*\n'), NodeType.Bold);

  expect(findParent(bold, (node) => node.is(NodeType.Headline))).toBe(
    undefined
  );
});

test('findParent stops at a [found, stop] result without a match', () => {
  const bold = findFirst(parseOrg('* Head *bold*\n'), NodeType.Bold);
  const found = findParent(bold, (node) =>
    node.is(NodeType.Title) ? [false, true] : node.is(NodeType.Root)
  );

  expect(found).toBe(undefined);
});

test('cleanValue drops markup operators', () => {
  const bold = findFirst(parseOrg('Some *bold* text'), NodeType.Bold);

  expect(bold.cleanValue).toBe('bold');
});

test('cleanValue joins nested text without line breaks', () => {
  const paragraph = findFirst(parseOrg('one /two/\n'), NodeType.Paragraph);

  expect(paragraph.cleanValue).toBe('one two');
});

test('cleanValue of a leaf is its value', () => {
  const text = findFirst(parseOrg('plain'), NodeType.Text);

  expect(text.cleanValue).toBe('plain');
});
