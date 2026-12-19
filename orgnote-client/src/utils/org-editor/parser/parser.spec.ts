import { expect, test } from 'vitest';
import type { PartialParse, Tree } from '@lezer/common';
import { EditorState, Text } from '@codemirror/state';
import { ensureSyntaxTree } from '@codemirror/language';
import type { OrgNode } from 'orgnote-api/parser';
import { orgMode } from './parser';
import { getLastParsedOrgNode, orgTreeOf } from './index';
import { headlineNodeName } from './node-ids';
import type { ParseTimings } from './index';

const parseDocument = (doc: string): Tree => orgMode().language.parser.parse(doc);

const nodeNames = (tree: Tree): string[] => {
  const names: string[] = [];
  tree.iterate({ enter: (node) => void names.push(node.name) });
  return names;
};

test('orgMode parser keeps headline titles and sections in the syntax tree', () => {
  const names = nodeNames(parseDocument('* Head\nBody text\n'));

  expect(names).toContain(headlineNodeName(1));
  expect(names).toContain('section');
});

test('orgMode parser places headline children at their source offsets', () => {
  const doc = 'Intro\n** Deep\nBody\n';
  const tree = parseDocument(doc);
  let found: { from: number; to: number } | undefined;
  tree.iterate({
    enter: (node) => {
      if (node.name === headlineNodeName(2)) found = { from: node.from, to: node.to };
    },
  });

  expect(tree.topNode.name).toBe('root');
  expect(found && doc.slice(found.from, found.to)).toBe('** Deep\n');
});

test('orgMode parser covers the whole document', () => {
  const doc = '#+TITLE: Note\n* A\n- item\n';

  expect(parseDocument(doc).length).toBe(doc.length);
});

test('orgMode parser exposes the parsed document with metadata', () => {
  parseDocument('#+TITLE: Fake note\n* A\n');

  expect(getLastParsedOrgNode()?.meta?.title).toBe('Fake note');
});

const LONG_DOCUMENT = Array.from(
  { length: 400 },
  (_, index) => `* Heading ${index}\nSome *bold* text ${index}\n`,
).join('');

const runToTree = (parse: PartialParse): { tree: Tree; slices: number } => {
  let slices = 1;
  let tree = parse.advance();
  while (!tree) {
    slices += 1;
    tree = parse.advance();
  }
  return { tree, slices };
};

test('orgMode parser returns no tree until a long document is parsed', () => {
  const parse = orgMode().language.parser.startParse(LONG_DOCUMENT);
  const { tree, slices } = runToTree(parse);

  expect(slices).toBeGreaterThan(1);
  expect(tree.length).toBe(LONG_DOCUMENT.length);
  expect(parse.stoppedAt).toBe(null);
  expect(parse.parsedPos).toBe(LONG_DOCUMENT.length);
});

test('orgMode parser reports growing progress while parsing', () => {
  const parse = orgMode().language.parser.startParse(LONG_DOCUMENT);
  const positions: number[] = [];
  while (!parse.advance()) positions.push(parse.parsedPos);

  expect(positions.length).toBeGreaterThan(0);
  expect(positions).toEqual([...positions].sort((a, b) => a - b));
});

test('orgMode parser stops at the end of the stopAt line with a partial tree', () => {
  const parse = orgMode().language.parser.startParse(LONG_DOCUMENT);
  parse.stopAt(200);
  const { tree } = runToTree(parse);
  const lineEnd = LONG_DOCUMENT.indexOf('\n', 200) + 1;

  expect(parse.stoppedAt).toBe(lineEnd);
  expect(tree.length).toBeGreaterThanOrEqual(lineEnd);
  expect(tree.length).toBeLessThan(LONG_DOCUMENT.length);
});

test('orgMode parser publishes the tree of a stopped parse for its own text', () => {
  const published: OrgNode[] = [];
  const parse = orgMode({ orgAstChanged: (node) => void published.push(node) }).language.parser.startParse(
    LONG_DOCUMENT,
  );
  parse.stopAt(200);
  runToTree(parse);

  expect(published).toHaveLength(1);
  expect(LONG_DOCUMENT.startsWith(published[0]!.rawValue)).toBe(true);
  expect(published[0]?.meta?.title).toBe(undefined);
});

test('orgMode parser ignores a parse that finishes after a newer one', () => {
  const published: string[] = [];
  const parser = orgMode({ orgAstChanged: (node) => void published.push(node.rawValue) }).language
    .parser;
  const older = parser.startParse('* Older\n');
  const newer = parser.startParse('* Newer\n');
  runToTree(newer);
  runToTree(older);

  expect(published).toEqual(['* Newer\n']);
  expect(getLastParsedOrgNode()?.rawValue).toBe('* Newer\n');
});

test('orgMode parser builds the tree once per parse', () => {
  const published: OrgNode[] = [];
  const parse = orgMode({ orgAstChanged: (node) => void published.push(node) }).language.parser.startParse(
    '* A\n',
  );
  const first = runToTree(parse).tree;

  expect(parse.advance()).toBe(first);
  expect(published).toHaveLength(1);
});

test('orgMode parser covers the whole document in an editor state, also after an edit', () => {
  const state = EditorState.create({ doc: LONG_DOCUMENT, extensions: [orgMode()] });
  const full = ensureSyntaxTree(state, state.doc.length, 5000);

  expect(full?.length).toBe(LONG_DOCUMENT.length);
  const edited = state.update({ changes: { from: 0, insert: '* New\n' } }).state;
  const tree = ensureSyntaxTree(edited, edited.doc.length, 5000);
  const names: string[] = [];
  tree?.iterate({ enter: (node) => void names.push(node.name), to: 10 });

  expect(tree?.length).toBe(edited.doc.length);
  expect(names).toContain(headlineNodeName(1));
});

const MANY_NODES = Array.from(
  { length: 3000 },
  (_, index) => `* Heading ${index}\n- item *bold* /it/ [[https://example.com][link]]\n`,
).join('');

test('orgMode parser keeps yielding while it builds the trees after parsing', () => {
  const parse = orgMode().language.parser.startParse(MANY_NODES);
  let stepsAfterParsing = 0;
  let tree = parse.advance();
  while (!tree) {
    if (parse.parsedPos === MANY_NODES.length) stepsAfterParsing += 1;
    tree = parse.advance();
  }

  expect(stepsAfterParsing).toBeGreaterThan(10);
  expect(tree.length).toBe(MANY_NODES.length);
});

test('orgMode parser publishes the Org tree only when its syntax tree is ready', () => {
  const published: OrgNode[] = [];
  const parse = orgMode({ orgAstChanged: (node) => void published.push(node) }).language.parser.startParse(
    MANY_NODES,
  );
  while (parse.parsedPos < MANY_NODES.length) parse.advance();
  Array.from({ length: 5 }).forEach(() => parse.advance());
  expect(published).toHaveLength(0);

  runToTree(parse);

  expect(published).toHaveLength(1);
  expect(published[0]?.end).toBe(MANY_NODES.length);
});

test('orgMode parser returns the same tree when advanced after it is done', () => {
  const parse = orgMode().language.parser.startParse('* A\n');
  const { tree } = runToTree(parse);

  expect(parse.advance()).toBe(tree);
});

test('orgTreeOf reuses the editor tree of a fully parsed document', () => {
  const state = EditorState.create({ doc: '#+TITLE: Fake\n* A\n', extensions: [orgMode()] });
  ensureSyntaxTree(state, state.doc.length, 5000);

  expect(orgTreeOf(state.doc)).toBe(getLastParsedOrgNode());
});

test('orgTreeOf parses a document version the editor has not parsed', () => {
  const state = EditorState.create({ doc: '* A\n', extensions: [orgMode()] });
  ensureSyntaxTree(state, state.doc.length, 5000);
  const edited = state.doc.replace(0, 0, Text.of(['* Newer', '']));

  const tree = orgTreeOf(edited);

  expect(tree).not.toBe(getLastParsedOrgNode());
  expect(tree.end).toBe(edited.length);
  expect(tree.children[0]?.title?.rawValue).toContain('Newer');
});

test('orgTreeOf parses the whole document when the editor tree stops at the viewport', () => {
  const state = EditorState.create({ doc: LONG_DOCUMENT, extensions: [orgMode()] });
  expect(getLastParsedOrgNode()?.end).toBeLessThan(LONG_DOCUMENT.length);

  expect(orgTreeOf(state.doc).end).toBe(LONG_DOCUMENT.length);
});

test('orgTreeOf keeps reusing a fully parsed tree after another editor parses', () => {
  const first = EditorState.create({ doc: '#+TITLE: Fake A\n* A\n', extensions: [orgMode()] });
  ensureSyntaxTree(first, first.doc.length, 5000);
  const firstTree = orgTreeOf(first.doc);
  const second = EditorState.create({ doc: 'inline *fake*\n', extensions: [orgMode()] });
  ensureSyntaxTree(second, second.doc.length, 5000);

  expect(orgTreeOf(first.doc)).toBe(firstTree);
  expect(orgTreeOf(second.doc)).toBe(getLastParsedOrgNode());
});

test('orgTreeOf parses a document once and reuses that tree', () => {
  const doc = Text.of(['* Fake once', '']);

  expect(orgTreeOf(doc)).toBe(orgTreeOf(doc));
});

test('orgMode parser reports the step timings of each completed parse once', () => {
  const reports: ParseTimings[] = [];
  const parse = orgMode({ onParseTimings: (timings) => void reports.push(timings) }).language.parser.startParse(
    LONG_DOCUMENT,
  );
  const { slices } = runToTree(parse);
  parse.advance();

  expect(reports).toHaveLength(1);
  expect(reports[0]?.outcome).toBe('complete');
  expect(reports[0]?.coveredLength).toBe(LONG_DOCUMENT.length);
  expect(reports[0]?.steps).toBe(slices);
  expect(reports[0]?.documentLength).toBe(LONG_DOCUMENT.length);
  expect(reports[0]?.longestStep).toBeLessThanOrEqual(reports[0]?.totalWork ?? 0);
});
