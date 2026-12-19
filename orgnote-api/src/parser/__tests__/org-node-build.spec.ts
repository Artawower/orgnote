import { beforeAll, expect, test } from 'vitest';
import { initParserSync, NodeType, parseOrg, parseOrgWithMeta, walkTree } from '../index';
import { readCorpusInputs } from './corpus';
import { readParserWasm } from './wasm-bytes';

beforeAll(() => initParserSync(readParserWasm()));

test('parseOrg gives every node the source text of its range for every corpus input', () => {
  const inputs = readCorpusInputs();
  expect(inputs.length).toBeGreaterThan(300);
  inputs.forEach((text) =>
    walkTree(parseOrg(text), (node) => {
      expect(node.rawValue).toBe(text.slice(node.start, node.end));
    })
  );
});

test('parseOrg keeps the source text in rawValue', () => {
  readCorpusInputs().forEach((text) =>
    expect(parseOrg(text).rawValue).toBe(text)
  );
});

test('parseOrgWithMeta puts document metadata on the root', () => {
  const root = parseOrgWithMeta('#+TITLE: Note\n* TODO a\n');
  expect(root.meta?.title).toBe('Note');
  expect(root.meta?.headings?.[0]?.title).toBe('a');
});

test('parseOrg links parents, titles, sections and siblings', () => {
  const root = parseOrg('* a\nbody\n* b\n');
  const [first, second] = root.children;
  expect(first.is(NodeType.Headline)).toBe(true);
  expect(first.parent).toBe(root);
  expect(first.title?.parent).toBe(first);
  expect(first.section?.rawValue).toBe('body\n');
  expect(first.next).toBe(second);
  expect(second.prev).toBe(first);
  expect(first.prev).toBeUndefined();
});
