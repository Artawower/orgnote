import { beforeAll, expect, test } from 'vitest';
import { parse_flat_with_meta } from 'orgnote-parser';
import type { OrgNode } from '../index';
import { initParserSync } from '../index';
import { buildOrgTree, OrgTreeBuilder } from '../model/build-tree';
import { readParserWasm } from './wasm-bytes';

beforeAll(() => initParserSync(readParserWasm()));

const TEXT = '#+TITLE: Fake note\n* A :tag:\n- [ ] item *bold*\n** B\ntext\n';

const shape = (node: OrgNode): unknown => ({
  type: node.type,
  start: node.start,
  end: node.end,
  value: node.value,
  parts: [node.title, node.section, ...node.children]
    .filter((part): part is OrgNode => !!part)
    .map(shape),
});

test('OrgTreeBuilder builds in small steps the same tree as buildOrgTree', () => {
  const builder = new OrgTreeBuilder(parse_flat_with_meta(TEXT));
  let root: OrgNode | undefined;
  let steps = 0;
  while (!root) {
    root = builder.step(3);
    steps += 1;
  }

  expect(steps).toBeGreaterThan(3);
  expect(shape(root)).toEqual(shape(buildOrgTree(parse_flat_with_meta(TEXT))));
  expect(root.meta?.title).toBe('Fake note');
});

test('OrgTreeBuilder returns nothing until the last node is built', () => {
  const builder = new OrgTreeBuilder(parse_flat_with_meta(TEXT));

  expect(builder.step(1)).toBe(undefined);
  expect(builder.step(Number.POSITIVE_INFINITY)?.type).toBe('root');
});

test('OrgTreeBuilder of an empty text is a lone root', () => {
  const root = new OrgTreeBuilder(parse_flat_with_meta('')).step();

  expect(root?.type).toBe('root');
  expect(root?.children).toEqual([]);
});
