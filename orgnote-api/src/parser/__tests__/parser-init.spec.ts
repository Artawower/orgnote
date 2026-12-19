import { beforeAll, expect, test, vi } from 'vitest';
import { readParserWasm } from './wasm-bytes';

// The test setup initializes the parser; this file needs a fresh module.
let parser: typeof import('../index');

beforeAll(async () => {
  vi.resetModules();
  parser = await import('../index');
});

test('parseOrg throws ParserNotReadyError before initialization', () => {
  expect(parser.isParserReady()).toBe(false);
  expect(() => parser.parseOrg('* a')).toThrow(parser.ParserNotReadyError);
});

test('initParser loads the module once for concurrent callers', async () => {
  const bytes = readParserWasm();
  await Promise.all([parser.initParser(bytes), parser.initParser(bytes)]);
  expect(parser.isParserReady()).toBe(true);
  expect(parser.parseOrg('* a').children[0]?.type).toBe('headline');
});

test('initParser resolves immediately once the parser is ready', async () => {
  await expect(parser.initParser()).resolves.toBeUndefined();
});
