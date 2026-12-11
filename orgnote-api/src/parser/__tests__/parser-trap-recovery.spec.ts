import { afterEach, beforeAll, expect, test, vi } from 'vitest';
import { OrgParser } from 'orgnote-parser';
import type { OrgNode, OrgParseSession } from '../index';
import { createParseSession, initParserSync, parseOrgWithMeta } from '../index';
import { callParser, parserGeneration } from '../runtime';
import { readParserWasm } from './wasm-bytes';

beforeAll(() => initParserSync(readParserWasm()));

afterEach(() => vi.restoreAllMocks());

const TEXT = Array.from({ length: 200 }, (_, index) => `* Fake heading ${index}\nBody *${index}*\n`).join('');

const trap = (): never => {
  throw new WebAssembly.RuntimeError('unreachable');
};

const runToTree = (session: OrgParseSession): OrgNode => {
  while (!session.advance());
  return session.finish();
};

const shape = (node: OrgNode): unknown => ({
  type: node.type,
  start: node.start,
  end: node.end,
  value: node.value,
  meta: node.meta,
  parts: [node.title, node.section, ...node.children]
    .filter((part): part is OrgNode => !!part)
    .map(shape),
});

test('callParser replaces the WASM instance after a trap and parsing works again', () => {
  const before = parserGeneration();

  expect(() => callParser(trap)).toThrow(WebAssembly.RuntimeError);

  expect(parserGeneration()).toBe(before + 1);
  expect(parseOrgWithMeta('#+TITLE: Fake\n* A\n').meta?.title).toBe('Fake');
});

test('callParser keeps the WASM instance after an ordinary error', () => {
  const before = parserGeneration();

  expect(() =>
    callParser(() => {
      throw new Error('fake failure');
    })
  ).toThrow('fake failure');

  expect(parserGeneration()).toBe(before);
});

test('createParseSession ends a session whose step traps and later sessions parse', () => {
  const session = createParseSession(TEXT);
  vi.spyOn(OrgParser.prototype, 'advance').mockImplementationOnce(trap);
  const before = parserGeneration();

  expect(() => session.advance()).toThrow();
  expect(parserGeneration()).toBe(before + 1);
  expect(() => session.advance()).toThrow('released');
  expect(shape(runToTree(createParseSession(TEXT)))).toEqual(shape(parseOrgWithMeta(TEXT)));
});

test('createParseSession restarts a session from an older instance and builds the full tree', () => {
  const session = createParseSession(TEXT);
  session.advance();
  const free = vi.spyOn(OrgParser.prototype, 'free');

  expect(() => callParser(trap)).toThrow();
  const tree = runToTree(session);

  expect(shape(tree)).toEqual(shape(parseOrgWithMeta(TEXT)));
  expect(free).toHaveBeenCalledTimes(1);
});

test('createParseSession keeps the requested stop when it restarts on a new instance', () => {
  const session = createParseSession(TEXT);
  session.stopAt(40);
  const stoppedAt = session.stoppedAt;

  expect(() => callParser(trap)).toThrow();
  const tree = runToTree(session);

  expect(session.stoppedAt).toBe(stoppedAt);
  expect(tree.end).toBe(stoppedAt);
});
