import { expect, test } from 'vitest';
import {
  initParser,
  isParserReady,
  parseOrgTree,
  ParserNotReadyError,
} from '../index';
import { readParserWasm } from './wasm-bytes';

test('parseOrgTree throws ParserNotReadyError before initialization', () => {
  expect(isParserReady()).toBe(false);
  expect(() => parseOrgTree('* a')).toThrow(ParserNotReadyError);
});

test('initParser loads the module once for concurrent callers', async () => {
  const bytes = readParserWasm();
  await Promise.all([initParser(bytes), initParser(bytes)]);
  expect(isParserReady()).toBe(true);
  expect(parseOrgTree('* a').children?.[0]?.type).toBe('headline');
});

test('initParser resolves immediately once the parser is ready', async () => {
  await expect(initParser()).resolves.toBeUndefined();
});
