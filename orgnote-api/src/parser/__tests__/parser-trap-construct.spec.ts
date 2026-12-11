import { afterEach, beforeAll, expect, test, vi } from 'vitest';
import * as wasm from 'orgnote-parser';
import type { OrgParseSession } from '../index';
import { createParseSession, initParserSync, parseOrgWithMeta } from '../index';
import { callParser, parserGeneration } from '../runtime';
import { readParserWasm } from './wasm-bytes';

const construction = vi.hoisted(() => ({ trapNext: false }));

vi.mock('orgnote-parser', async (importOriginal) => {
  const original = await importOriginal<typeof wasm>();
  class TrappingOrgParser extends original.OrgParser {
    constructor(text: string) {
      if (construction.trapNext) {
        construction.trapNext = false;
        throw new WebAssembly.RuntimeError('unreachable');
      }
      super(text);
    }
  }
  return { ...original, OrgParser: TrappingOrgParser };
});

beforeAll(() => initParserSync(readParserWasm()));

afterEach(() => {
  construction.trapNext = false;
  vi.restoreAllMocks();
});

const TEXT = Array.from({ length: 100 }, (_, index) => `* Fake heading ${index}\n`).join('');

const trapInstance = (): void => {
  expect(() =>
    callParser(() => {
      throw new WebAssembly.RuntimeError('unreachable');
    })
  ).toThrow();
};

const runToEnd = (session: OrgParseSession): void => {
  while (!session.advance());
};

test('createParseSession replaces the WASM instance when constructing the parser traps', () => {
  const before = parserGeneration();
  construction.trapNext = true;

  expect(() => createParseSession(TEXT)).toThrow(WebAssembly.RuntimeError);

  expect(parserGeneration()).toBe(before + 1);
  expect(parseOrgWithMeta(TEXT).end).toBe(TEXT.length);
});

test('createParseSession frees nothing from an older instance when its restart traps', () => {
  const session = createParseSession(TEXT);
  session.advance();
  trapInstance();
  const free = vi.spyOn(wasm.OrgParser.prototype, 'free');
  const before = parserGeneration();
  construction.trapNext = true;

  expect(() => session.advance()).toThrow();
  session.dispose();

  expect(parserGeneration()).toBe(before + 1);
  expect(free).not.toHaveBeenCalled();
  expect(() => session.advance()).toThrow('released');
});

test('createParseSession of an older instance still finishes when its restart succeeds', () => {
  const session = createParseSession(TEXT);
  session.advance();
  trapInstance();

  runToEnd(session);

  expect(session.finish().end).toBe(TEXT.length);
});
