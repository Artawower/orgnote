import { expect, test } from 'vitest';
import { EditorState } from '@codemirror/state';
import { parseOrgWithMeta } from 'orgnote-api/parser';
import { coversDocument, syntaxTreeChanged } from './syntax-updates';
import { orgMode } from './parser';

test('coversDocument is true for a parse of the whole document', () => {
  const doc = '#+STARTUP: overview\n* A\n';

  expect(coversDocument(parseOrgWithMeta(doc), EditorState.create({ doc }))).toBe(true);
});

test('coversDocument is false for a parse of a prefix', () => {
  const state = EditorState.create({ doc: '* A\n* B\n' });

  expect(coversDocument(parseOrgWithMeta('* A\n'), state)).toBe(false);
});

test('syntaxTreeChanged is false for a transaction that keeps the tree', () => {
  const startState = EditorState.create({ doc: '* A\n', extensions: [orgMode()] });
  const { state } = startState.update({ selection: { anchor: 1 } });

  expect(syntaxTreeChanged({ state, startState })).toBe(false);
});

test('syntaxTreeChanged is true after an edit reparses the document', () => {
  const startState = EditorState.create({ doc: '* A\n', extensions: [orgMode()] });
  const { state } = startState.update({ changes: { from: 4, insert: '* B\n' } });

  expect(syntaxTreeChanged({ state, startState })).toBe(true);
});
