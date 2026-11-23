import { expect, test } from 'vitest';
import type { Tree } from '@lezer/common';
import { orgMode } from './parser';
import { getLastParsedOrgNode } from './index';

const parseDocument = (doc: string): Tree => orgMode().language.parser.parse(doc);

const nodeNames = (tree: Tree): string[] => {
  const names: string[] = [];
  tree.iterate({ enter: (node) => void names.push(node.name) });
  return names;
};

test('orgMode parser keeps headline titles and sections in the syntax tree', () => {
  const names = nodeNames(parseDocument('* Head\nBody text\n'));

  expect(names).toContain('Headline-1');
  expect(names).toContain('section');
});

test('orgMode parser places headline children at their source offsets', () => {
  const doc = 'Intro\n** Deep\nBody\n';
  const tree = parseDocument(doc);
  let found: { from: number; to: number } | undefined;
  tree.iterate({
    enter: (node) => {
      if (node.name === 'Headline-2') found = { from: node.from, to: node.to };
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
