import { afterEach, expect, test, vi } from 'vitest';
import type { Tree } from '@lezer/common';
import { createParseSession } from 'orgnote-api/parser';
import type { OrgPartialParseOptions } from './org-partial-parse';
import { OrgPartialParse } from './org-partial-parse';
import type { ParseTimings } from './parse-timings';

afterEach(() => vi.restoreAllMocks());

const TEXT = Array.from({ length: 300 }, (_, index) => `* Fake heading ${index}\nBody ${index}\n`).join('');

const fakeClock = (): { pass: (ms: number) => void } => {
  let now = 0;
  vi.spyOn(performance, 'now').mockImplementation(() => now);
  return { pass: (ms) => void (now += ms) };
};

const createParse = (options: Partial<OrgPartialParseOptions> = {}) => {
  const reports: ParseTimings[] = [];
  const parse = new OrgPartialParse({
    startSession: () => createParseSession(TEXT),
    text: TEXT,
    onAdvance: () => {},
    onTree: () => {},
    onTimings: (timings) => void reports.push(timings),
    ...options,
  });
  return { parse, reports };
};

const runToTree = (parse: OrgPartialParse): Tree => {
  let tree = parse.advance();
  while (!tree) tree = parse.advance();
  return tree;
};

test('OrgPartialParse counts bookkeeping done inside advance as step time', () => {
  const clock = fakeClock();
  const { parse, reports } = createParse({ onAdvance: () => clock.pass(60) });

  runToTree(parse);

  expect(reports[0]?.longestStep).toBe(60);
  expect(reports[0]?.totalWork).toBe(60 * (reports[0]?.steps ?? 0));
});

test('OrgPartialParse reports the work of a parse released before it finished', () => {
  const { parse, reports } = createParse();
  parse.advance();
  parse.advance();
  const parsedBeforeRelease = parse.parsedPos;

  parse.releaseUnfinishedSession();
  parse.releaseUnfinishedSession();

  expect(reports).toHaveLength(1);
  expect(reports[0]?.outcome).toBe('abandoned');
  expect(reports[0]?.steps).toBe(2);
  expect(reports[0]?.coveredLength).toBe(parsedBeforeRelease);
  expect(parsedBeforeRelease).toBeGreaterThan(0);
});

test('OrgPartialParse reports a failed step and rethrows its error', () => {
  const { parse, reports } = createParse({
    startSession: () => {
      throw new Error('fake failure');
    },
  });

  expect(() => parse.advance()).toThrow('fake failure');

  expect(reports.map(({ outcome, steps }) => [outcome, steps])).toEqual([['failed', 1]]);
});

test('OrgPartialParse reports a parse stopped before the end with its covered length', () => {
  const { parse, reports } = createParse();
  parse.stopAt(100);

  runToTree(parse);

  expect(reports[0]?.outcome).toBe('stopped');
  expect(reports[0]?.coveredLength).toBeLessThan(TEXT.length);
  expect(reports[0]?.documentLength).toBe(TEXT.length);
});

test('OrgPartialParse counts each step once when a released parse restarts', () => {
  const { parse, reports } = createParse();
  parse.advance();
  parse.releaseUnfinishedSession();
  let steps = 0;
  let tree: Tree | null = null;
  while (!tree) {
    tree = parse.advance();
    steps += 1;
  }

  expect(reports.map(({ outcome }) => outcome)).toEqual(['abandoned', 'complete']);
  expect(reports[1]?.steps).toBe(steps);
});
