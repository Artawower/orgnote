import { expect, test } from 'vitest';
import type { Tree } from '@lezer/common';
import { NodeType, parseOrgWithMeta, walkTree, type OrgNode } from 'orgnote-api/parser';
import { buildSyntaxTree, SyntaxTreeBuilder } from './syntax-tree';
import {
  EditorNodeName,
  MAX_HEADLINE_NAME_LEVEL,
  headlineNodeName,
  isHeadlineNodeName,
} from './node-ids';
import { FakeCodeParser, SteppedFakeParser } from '../../../../test/fake-code-parsers';

interface Span {
  name: string;
  from: number;
  to: number;
}

const treeSpans = (tree: Tree): Span[] => {
  const spans: Span[] = [];
  tree.iterate({ enter: (node) => void spans.push({ name: node.name, from: node.from, to: node.to }) });
  return spans;
};

const orgSpans = (root: OrgNode): Span[] => {
  const spans: Span[] = [];
  walkTree(root, (node) => void spans.push({ name: node.type, from: node.start, to: node.end }));
  return spans;
};

const SAMPLE = [
  '#+TITLE: Fake note',
  '* Heading :tag:',
  'Some *bold* and /italic/ text with [[https://example.com][a link]].',
  '- first',
  '  - [ ] nested',
  '| a | b |',
  ':PROPERTIES:',
  ':ID: fake-id',
  ':END:',
  '** Second',
  '#+begin_quote',
  'quoted *text*',
  '#+end_quote',
  '',
].join('\n');

const editorName = (span: Span, root: OrgNode): string => {
  if (span.name !== NodeType.Title) return span.name;
  let level: number | undefined;
  walkTree(root, (node) => {
    if (node.is(NodeType.Title) && node.start === span.from && node.parent?.is(NodeType.Headline)) {
      level = node.parent.level;
    }
  });
  return level ? headlineNodeName(level) : span.name;
};

test('buildSyntaxTree has a node for every Org node, in order and at its range', () => {
  const root = parseOrgWithMeta(SAMPLE);
  const expected = orgSpans(root).map((span) => ({ ...span, name: editorName(span, root) }));
  const orgNames: Record<string, NodeType> = {
    [EditorNodeName.ListBullet]: NodeType.Operator,
    [EditorNodeName.FileTag]: NodeType.Text,
    [EditorNodeName.ProgressMark]: NodeType.Operator,
  };
  const actual = treeSpans(buildSyntaxTree(root, SAMPLE)).map((span) => ({
    ...span,
    name: orgNames[span.name] ?? span.name,
  }));

  expect(actual).toEqual(expected);
});

test('buildSyntaxTree names headline titles, bullets and file tags for highlighting', () => {
  const text = '#+FILETAGS: :fake:\n* One\n** Two\n- item\n';
  const names = treeSpans(buildSyntaxTree(parseOrgWithMeta(text), text)).map((span) => span.name);

  expect(names).toEqual(
    expect.arrayContaining([headlineNodeName(1), headlineNodeName(2), EditorNodeName.ListBullet]),
  );
});

test('buildSyntaxTree keeps the level of deep headlines', () => {
  const text = `${'*'.repeat(20)} Deep\n`;
  const names = treeSpans(buildSyntaxTree(parseOrgWithMeta(text), text)).map((span) => span.name);

  expect(names).toContain(headlineNodeName(20));
});

test('buildSyntaxTree names headlines deeper than 127 levels Headline-127', () => {
  const text = `${'*'.repeat(130)} Very deep\n`;
  const names = treeSpans(buildSyntaxTree(parseOrgWithMeta(text), text)).map((span) => span.name);

  expect(names).toContain(headlineNodeName(127));
  expect(names.filter(isHeadlineNodeName)).toEqual([headlineNodeName(MAX_HEADLINE_NAME_LEVEL)]);
});

test('buildSyntaxTree mounts the tree of a source block language at its body', () => {
  const text = 'Intro\n#+begin_src fake\nconst x = 1;\n#+end_src\n';
  const parser = new FakeCodeParser();
  const spans = treeSpans(buildSyntaxTree(parseOrgWithMeta(text), text, { fake: parser }));
  const body = text.indexOf('const');

  expect(parser.inputs).toEqual(['const x = 1;']);
  expect(spans).toContainEqual({ name: 'FakeCode', from: body, to: body + 'const x = 1;'.length });
  expect(spans.map((span) => span.name)).not.toContain(NodeType.BlockBody);
});

test('buildSyntaxTree keeps a source body as Org nodes without a parser for its language', () => {
  const text = '#+begin_src unknown\ncode\n#+end_src\n';
  const names = treeSpans(buildSyntaxTree(parseOrgWithMeta(text), text, { fake: new FakeCodeParser() })).map(
    (span) => span.name,
  );

  expect(names).toContain(NodeType.BlockBody);
});

test('buildSyntaxTree of an empty document is an empty root', () => {
  const tree = buildSyntaxTree(parseOrgWithMeta(''), '');

  expect(tree.length).toBe(0);
  expect(treeSpans(tree)).toEqual([{ name: NodeType.Root, from: 0, to: 0 }]);
});

test('buildSyntaxTree uses the length of a partial tree', () => {
  const text = '* A\ntext\n';
  const root = parseOrgWithMeta('* A\n');

  expect(buildSyntaxTree(root, text).length).toBe(4);
});

test('SyntaxTreeBuilder builds in small steps the same tree as buildSyntaxTree', () => {
  const root = parseOrgWithMeta(SAMPLE);
  const builder = new SyntaxTreeBuilder(root, SAMPLE);
  let tree: Tree | undefined;
  let steps = 0;
  while (!tree) {
    tree = builder.step(5);
    steps += 1;
  }

  expect(steps).toBeGreaterThan(5);
  expect(treeSpans(tree)).toEqual(treeSpans(buildSyntaxTree(root, SAMPLE)));
});

test('SyntaxTreeBuilder returns nothing until every node is visited', () => {
  const builder = new SyntaxTreeBuilder(parseOrgWithMeta(SAMPLE), SAMPLE);

  expect(builder.step(1)).toBe(undefined);
  expect(builder.step(Number.POSITIVE_INFINITY)?.length).toBe(SAMPLE.length);
});

test('SyntaxTreeBuilder advances a nested language parse across steps', () => {
  const text = 'Intro\n#+begin_src fake\nconst x = 1;\n#+end_src\nAfter\n';
  const root = parseOrgWithMeta(text);
  const parser = new SteppedFakeParser(10_000);
  const builder = new SyntaxTreeBuilder(root, text, { fake: parser });
  let tree: Tree | undefined;
  let steps = 0;
  while (!tree) {
    tree = builder.step(1024);
    steps += 1;
  }
  const body = text.indexOf('const');

  expect(steps).toBeGreaterThan(100);
  expect(parser.advanceCalls).toBe(10_000);
  expect(treeSpans(tree)).toContainEqual({ name: 'FakeCode', from: body, to: body + 'const x = 1;'.length });
  expect(treeSpans(tree)).toEqual(treeSpans(buildSyntaxTree(root, text, { fake: new SteppedFakeParser(3) })));
});

test('buildSyntaxTree names progress cookie marks apart from hidden headline operators', () => {
  const text = '* Fake [1/3] and [33%]\n';
  const spans = treeSpans(buildSyntaxTree(parseOrgWithMeta(text), text));
  const marks = spans
    .filter((span) => span.name === EditorNodeName.ProgressMark)
    .map((span) => text.slice(span.from, span.to));

  expect(marks).toEqual(['[', '/', ']', '[', '%', ']']);
  expect(spans.filter((span) => span.name === NodeType.Operator).map((span) => text.slice(span.from, span.to))).toEqual(['* ']);
});
