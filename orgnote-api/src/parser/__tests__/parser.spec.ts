import { beforeAll, expect, test } from 'vitest';
import {
  initParserSync,
  NodeType,
  parseOrg,
  parseOrgTimestamp,
  parseOrgWithMeta,
} from '../index';
import { readParserWasm } from './wasm-bytes';

beforeAll(() => initParserSync(readParserWasm()));

test('parseOrg returns the tree with UTF-16 ranges', () => {
  const tree = parseOrg('* Привет 😀\ntext\n');
  expect(tree.type).toBe(NodeType.Root);
  expect(tree.end).toBe('* Привет 😀\ntext\n'.length);
  expect(tree.children[0]?.type).toBe(NodeType.Headline);
});

test('parseOrgWithMeta collects heading metadata', () => {
  const tree = parseOrgWithMeta(
    '* TODO a\nSCHEDULED: <2026-01-10 Sat 9:00-10:30>\n'
  );
  const scheduled = tree.meta?.headings?.[0]?.scheduled;
  expect(scheduled?.date).toBe('2026-01-10T09:00');
  expect(scheduled?.to).toBe('2026-01-10T10:30');
});

test('parseOrgTimestamp returns undefined for text that is no timestamp', () => {
  expect(parseOrgTimestamp('not a date')).toBeUndefined();
  expect(parseOrgTimestamp('<2026-01-10 Сб>')?.date).toBe('2026-01-10');
});

test('initParserSync is a no-op once the parser is ready', () => {
  expect(() => initParserSync(new Uint8Array())).not.toThrow();
});
