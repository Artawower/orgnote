import { beforeAll, expect, test } from 'vitest';
import { parse_flat, parse_flat_with_meta } from 'orgnote-parser';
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

const HEADINGS = Array.from(
  { length: 40 },
  (_, index) => `* TODO Fake task ${index} :tag:\nSCHEDULED: <2026-01-0${(index % 9) + 1} Thu>\n`,
).join('');

test('OrgTreeBuilder parses headings in steps into the root metadata', () => {
  const text = `#+TITLE: Fake note 😀\n${HEADINGS}`;
  const builder = new OrgTreeBuilder(parse_flat_with_meta(text));
  let root: OrgNode | undefined;
  let stepsAfterNodes = 0;
  expect(builder.step(Number.POSITIVE_INFINITY, 0)).toBe(undefined);
  while (!root) {
    root = builder.step(Number.POSITIVE_INFINITY, 7);
    stepsAfterNodes += 1;
  }

  expect(stepsAfterNodes).toBeGreaterThan(5);
  expect(root.meta).toEqual(buildOrgTree(parse_flat_with_meta(text)).meta);
  expect(root.meta?.title).toBe('Fake note 😀');
  expect(root.meta?.headings).toHaveLength(40);
  expect(root.meta?.headings?.[0]?.start).toBe(text.indexOf('* TODO'));
});

test('OrgTreeBuilder keeps an empty headings list and leaves metadata out without meta', () => {
  const withMeta = buildOrgTree(parse_flat_with_meta('#+TITLE: Fake\n'));
  const withoutMeta = buildOrgTree(parse_flat('#+TITLE: Fake\n'));

  expect(withMeta.meta?.headings ?? []).toEqual([]);
  expect(withoutMeta.meta).toBe(undefined);
});

test('OrgTreeBuilder returns the same root when stepped after it is done', () => {
  const builder = new OrgTreeBuilder(parse_flat_with_meta(TEXT));
  const root = builder.step(Number.POSITIVE_INFINITY);

  expect(builder.step()).toBe(root);
});
