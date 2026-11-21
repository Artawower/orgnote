import { beforeAll, expect, test } from 'vitest';
import {
  findNextSibling,
  initParserSync,
  NodeType,
  OrgNode,
  parseOrg,
  walkTree,
} from '../index';
import { readParserWasm } from './wasm-bytes';

beforeAll(() => initParserSync(readParserWasm()));

const textNode = (value: string): OrgNode =>
  new OrgNode({ type: NodeType.Text, value });

test('OrgNode.setValue updates the text and the positions after it', () => {
  const root = parseOrg('* TODO a\n* b\n');
  const keyword = root.children[0].title?.children.find((node) =>
    node.is(NodeType.TodoKeyword)
  );
  keyword?.setValue('DONE-LATER');
  expect(root.rawValue).toBe('* DONE-LATER a\n* b\n');
  expect(root.children[1].start).toBe('* DONE-LATER a\n'.length);
  expect(root.end).toBe(root.rawValue.length);
});

test('OrgNode.addChild and removeNode move nodes between trees', () => {
  const root = parseOrg('a\n');
  const snippet = parseOrg('* x\n');
  const headline = snippet.children[0];
  snippet.removeNode(headline);
  expect(headline.parent).toBeUndefined();
  expect(headline.start).toBe(0);
  root.addChild(headline);
  expect(root.rawValue).toBe('a\n* x\n');
  expect(headline.start).toBe(2);
  expect(snippet.rawValue).toBe('');
});

test('OrgNode.addChild rejects a node that still has a parent', () => {
  const root = parseOrg('* x\n');
  expect(() => root.addChild(root.children[0])).toThrow();
});

test('OrgNode.removeNode ignores a node that is not a child', () => {
  const root = parseOrg('a\n');
  expect(() => root.removeNode(textNode('x'))).not.toThrow();
  expect(root.rawValue).toBe('a\n');
});

test('OrgNode.setLevel rewrites the stars', () => {
  const root = parseOrg('** a\n');
  root.children[0].setLevel(1);
  expect(root.rawValue).toBe('* a\n');
  expect(root.children[0].level).toBe(1);
  expect(() => textNode('x').setLevel(2)).toThrow();
});

test('OrgNode.childrenList is a snapshot safe to mutate through', () => {
  const root = parseOrg('* a\n* b\n');
  root.childrenList.forEach((child) => root.removeNode(child));
  expect(root.children).toHaveLength(0);
  expect(root.rawValue).toBe('');
});

test('walkTree visits text order and skips subtrees on true', () => {
  const root = parseOrg('* a\nb\n');
  const visited: string[] = [];
  walkTree(root, (node) => {
    visited.push(node.type);
    return node.is(NodeType.Title);
  });
  expect(visited.slice(0, 4)).toEqual([
    NodeType.Root,
    NodeType.Headline,
    NodeType.Title,
    NodeType.Section,
  ]);
});

test('findNextSibling stops at the stop predicate', () => {
  const [a, b, c] = parseOrg('* a\n* b\n* c\n').children;
  expect(findNextSibling(a, (node) => node === c)).toBe(c);
  expect(
    findNextSibling(
      a,
      (node) => node === c,
      (node) => node === b
    )
  ).toBeUndefined();
});

test('OrgNode.addChild rejects itself and its ancestors without changing the tree', () => {
  const root = parseOrg('* a\nb\n');
  const headline = root.children[0];
  const section = headline.section!;
  expect(() => root.addChild(root)).toThrow();
  expect(() => section.addChild(root)).toThrow();
  expect(root.parent).toBeUndefined();
  expect(root.rawValue).toBe('* a\nb\n');
  expect(root.end).toBe(6);
});

test('OrgNode value assignment keeps positions current', () => {
  const root = parseOrg('a\nb\n');
  const leaf = root.children[0].children[0];
  leaf.value = 'long';
  expect(root.rawValue).toBe('long\nb\n');
  expect(root.end).toBe(7);
});

test('OrgNode.detach removes the node from its parent', () => {
  const root = parseOrg('* a\n* b\n');
  const [first, second] = root.children;
  first.detach();
  expect(first.parent).toBeUndefined();
  expect(root.children).toEqual([second]);
  expect(second.start).toBe(0);
  expect(() => first.detach()).not.toThrow();
});

test('OrgNode.detach removes a title or section from its headline', () => {
  const root = parseOrg('* a\nb\n');
  const headline = root.children[0];
  const section = headline.section!;
  section.detach();
  expect(headline.section).toBeUndefined();
  expect(section.parent).toBeUndefined();
  expect(root.rawValue).toBe('* a\n');
  expect(section.rawValue).toBe('b\n');
  headline.title!.detach();
  expect(headline.title).toBeUndefined();
  expect(root.end).toBe(0);
});
