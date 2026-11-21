import { expect, test } from 'vitest';
import { initParser, isParserReady, parseOrgTree } from '../index';
import { readParserWasm } from './wasm-bytes';

test('initParser can be retried after a failed load', async () => {
  await expect(initParser(new Uint8Array([0, 1, 2]))).rejects.toThrow();
  expect(isParserReady()).toBe(false);
});

test('initParser accepts a promised URL', async () => {
  const url = `data:application/wasm;base64,${readParserWasm().toString('base64')}`;
  await initParser(Promise.resolve(url));
  expect(isParserReady()).toBe(true);
  expect(parseOrgTree('* a').children?.[0]?.type).toBe('headline');
});
