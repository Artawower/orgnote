import { beforeAll, expect, test } from 'vitest';
import type { OrgNode, OrgParseSession } from '../index';
import {
  createParseSession,
  initParserSync,
  NodeType,
  parseOrg,
  parseOrgWithMeta,
} from '../index';
import { readCorpusInputs } from './corpus';
import { readParserWasm } from './wasm-bytes';

beforeAll(() => initParserSync(readParserWasm()));

const LONG_DOCUMENT = Array.from(
  { length: 400 },
  (_, index) => `* Heading ${index}\nSome *bold* text ${index}\n`
).join('');

const runToEnd = (session: OrgParseSession): number => {
  let slices = 1;
  while (!session.advance()) slices += 1;
  return slices;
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

test('createParseSession builds the same tree as parseOrgWithMeta for every corpus input', () => {
  readCorpusInputs().forEach((text) => {
    const session = createParseSession(text);
    runToEnd(session);

    expect(shape(session.finish())).toEqual(shape(parseOrgWithMeta(text)));
  });
});

test('createParseSession parses a long document in several slices', () => {
  const session = createParseSession(LONG_DOCUMENT);

  expect(runToEnd(session)).toBeGreaterThan(1);
  expect(session.stoppedAt).toBe(undefined);
  expect(session.parsedPos).toBe(LONG_DOCUMENT.length);
});

test('createParseSession reports progress between slices', () => {
  const session = createParseSession(LONG_DOCUMENT);
  const positions: number[] = [];
  while (!session.advance()) positions.push(session.parsedPos);

  expect(positions.length).toBeGreaterThan(0);
  expect(positions).toEqual([...positions].sort((a, b) => a - b));
  expect(positions.at(-1)).toBeLessThanOrEqual(LONG_DOCUMENT.length);
  session.dispose();
});

const lineEndAfter = (text: string, pos: number): number => text.indexOf('\n', pos) + 1;

test('createParseSession stops at the end of the stop line with a partial tree', () => {
  const text = `#+TITLE: Fake note\n${LONG_DOCUMENT}`;
  const session = createParseSession(text);
  session.stopAt(200);
  runToEnd(session);
  const root = session.finish();

  expect(session.stoppedAt).toBe(lineEndAfter(text, 200));
  expect(root.end).toBeGreaterThanOrEqual(lineEndAfter(text, 200));
  expect(root.end).toBeLessThan(text.length);
  expect(root.meta?.title).toBe(undefined);
  expect(text.startsWith(root.rawValue)).toBe(true);
});

test('createParseSession keeps the earliest stop position', () => {
  const session = createParseSession(LONG_DOCUMENT);
  session.stopAt(300);
  session.stopAt(100);
  session.stopAt(500);
  runToEnd(session);

  expect(session.stoppedAt).toBe(lineEndAfter(LONG_DOCUMENT, 100));
  session.dispose();
});

test('createParseSession has no stop position when the stop is past the text', () => {
  const session = createParseSession('* Short\n');
  session.stopAt(1000);
  runToEnd(session);

  expect(session.stoppedAt).toBe(undefined);
  expect(session.finish().rawValue).toBe('* Short\n');
});

test('createParseSession keeps the whole line when stopped inside headline stars', () => {
  const session = createParseSession('* A\nnext\n');
  session.stopAt(1);
  runToEnd(session);

  expect(session.stoppedAt).toBe(4);
  expect(session.finish().rawValue).toBe('* A\n');
});

test('createParseSession completes with metadata when stopped at the end of the text', () => {
  const text = '#+TITLE: Fake note\n* A\n';
  const session = createParseSession(text);
  session.stopAt(text.length);
  runToEnd(session);

  expect(session.stoppedAt).toBe(undefined);
  expect(session.finish().meta?.title).toBe('Fake note');
});

test('createParseSession completes when a stop comes after the last token was parsed', () => {
  const text = `#+TITLE: Fake note\n${'a b c\n'.repeat(84)}`;
  const session = createParseSession(text);
  while (!session.advance()) {
    if (session.parsedPos === text.length) session.stopAt(session.parsedPos);
  }

  expect(session.stoppedAt).toBe(undefined);
  expect(session.finish().meta?.title).toBe('Fake note');
});

test('createParseSession of an empty text completes', () => {
  const session = createParseSession('');
  session.stopAt(0);
  runToEnd(session);

  expect(session.stoppedAt).toBe(undefined);
  expect(session.finish().end).toBe(0);
});

test('createParseSession carries document metadata on a complete parse', () => {
  const session = createParseSession('#+TITLE: Fake note\n* A\n');
  runToEnd(session);

  expect(session.finish().meta?.title).toBe('Fake note');
});

test('createParseSession finish returns the same tree and ignores later calls', () => {
  const session = createParseSession('* A\ntext\n');
  runToEnd(session);
  const root = session.finish();

  expect(session.finish()).toBe(root);
  expect(session.advance()).toBe(true);
  expect(() => session.stopAt(1)).not.toThrow();
  expect(() => session.dispose()).not.toThrow();
});

test('createParseSession finish after dispose throws', () => {
  const session = createParseSession('* A\n');
  session.dispose();

  expect(() => session.finish()).toThrow(/released/);
  expect(() => session.dispose()).not.toThrow();
});

test('createParseSession uses UTF-16 positions', () => {
  const text = 'Привет 👋 *мир*\n';
  const session = createParseSession(text);
  runToEnd(session);
  const root = session.finish();

  expect(root.end).toBe(text.length);
  expect(shape(root)).toEqual(shape(parseOrg(text)));
});

test('createParseSession tree is an ordinary editable node tree', () => {
  const session = createParseSession('* A\n');
  runToEnd(session);
  const headline = session.finish().children[0];

  expect(headline?.is(NodeType.Headline)).toBe(true);
  headline?.setLevel(2);
  expect(headline?.rawValue).toBe('** A\n');
});

/** Enough nodes for finishing to take several steps. */
const MANY_NODES = Array.from(
  { length: 3000 },
  (_, index) => `* Heading ${index}\n- item *bold* /it/ [[https://example.com][link]]\n`
).join('');

test('createParseSession builds the tree in several steps after parsing ends', () => {
  const session = createParseSession(MANY_NODES);
  let stepsAfterParsing = 0;
  while (!session.advance()) {
    if (session.parsedPos === MANY_NODES.length) stepsAfterParsing += 1;
  }

  expect(stepsAfterParsing).toBeGreaterThan(9);
  expect(shape(session.finish())).toEqual(shape(parseOrgWithMeta(MANY_NODES)));
});

test('createParseSession ignores a stop once parsing has ended', () => {
  const session = createParseSession(MANY_NODES);
  while (session.parsedPos < MANY_NODES.length) session.advance();
  session.advance();
  session.stopAt(10);

  expect(session.stoppedAt).toBe(undefined);
  expect(session.finish().end).toBe(MANY_NODES.length);
});

test('createParseSession dispose while building the tree releases it', () => {
  const session = createParseSession(MANY_NODES);
  while (session.parsedPos < MANY_NODES.length) session.advance();
  Array.from({ length: 12 }).forEach(() => session.advance());
  session.dispose();

  expect(() => session.finish()).toThrow(/released/);
});
