import { beforeAll, expect, test, vi } from 'vitest';
import { readParserWasm } from './wasm-bytes';

// The test setup initializes the parser; this file needs a fresh module.
let parser: typeof import('../index');

beforeAll(async () => {
  vi.resetModules();
  parser = await import('../index');
});

test('initParser can be retried after a failed load', async () => {
  await expect(parser.initParser(new Uint8Array([0, 1, 2]))).rejects.toThrow();
  expect(parser.isParserReady()).toBe(false);
});

test('initParser accepts a promised URL', async () => {
  const url = `data:application/wasm;base64,${readParserWasm().toString('base64')}`;
  await parser.initParser(Promise.resolve(url));
  expect(parser.isParserReady()).toBe(true);
  expect(parser.parseOrgTree('* a').children?.[0]?.type).toBe('headline');
});
