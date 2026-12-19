import { beforeAll, expect, test } from 'vitest';
import { parse } from 'orgnote-parser';
import type { RawOrgNode } from 'orgnote-parser';
import type { OrgNode } from '../index';
import { initParserSync, NodeType, parseOrg, parseOrgWithMeta } from '../index';
import { readCorpusInputs } from './corpus';
import { readParserWasm } from './wasm-bytes';

beforeAll(() => initParserSync(readParserWasm()));

const toRaw = (node: OrgNode): RawOrgNode => {
  const optional = {
    value: node.value,
    level: node.level,
    ordered: node.ordered,
    checked: node.checked,
    properties: node.properties,
    meta: node.meta,
    title: node.title && toRaw(node.title),
    section: node.section && toRaw(node.section),
    children: node.children.length ? node.children.map(toRaw) : undefined,
  };
  const present = Object.entries(optional).filter(
    ([, value]) => value !== undefined
  );
  return {
    type: node.type,
    start: node.start,
    end: node.end,
    ...Object.fromEntries(present),
  };
};

test('parseOrg builds the same tree as the raw Rust parse for every corpus input', () => {
  const inputs = readCorpusInputs();
  expect(inputs.length).toBeGreaterThan(300);
  inputs.forEach((text) => {
    expect(toRaw(parseOrg(text))).toEqual(parse(text));
  });
});

test('parseOrg keeps the source text in rawValue', () => {
  readCorpusInputs().forEach((text) =>
    expect(parseOrg(text).rawValue).toBe(text)
  );
});

test('NodeType covers every node type in the corpus', () => {
  const known = new Set<string>(Object.values(NodeType));
  const seen = new Set<string>();
  const collect = (node: RawOrgNode): void => {
    seen.add(node.type);
    [node.title, node.section, ...(node.children ?? [])].forEach(
      (part) => part && collect(part)
    );
  };
  readCorpusInputs().forEach((text) => collect(parse(text)));
  expect([...seen].filter((type) => !known.has(type))).toEqual([]);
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
