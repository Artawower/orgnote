import { expect, test } from 'vitest';
import { EditorState } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { countChunks, applyNonOverlapping, mergeExtensions, nonOverlapping } from './conflict-comparison';

const stateOf = (local: string, remote: string) =>
  EditorState.create({
    doc: local,
    extensions: mergeExtensions({
      original: remote,
      editable: false,
      labels: { scope: 'This block', accept: 'accept', reject: 'reject' },
      locked: () => false,
      onChange: () => undefined,
    }),
  });

const decisions = (state: EditorState, base: string) =>
  nonOverlapping(state, base).map(({ chunk, action }) => [chunk.fromB, action]);

test('nonOverlapping keeps local-only edits and takes server-only edits', () => {
  const state = stateOf('A\nb\nc\nd\ne\n', 'a\nb\nc\nd\nE\n');

  expect(decisions(state, 'a\nb\nc\nd\ne\n')).toEqual([
    [0, 'accept'],
    [8, 'reject'],
  ]);
});

test('nonOverlapping leaves a line both sides changed for the user', () => {
  const state = stateOf('a\nmine\nc\n', 'a\ntheirs\nc\n');

  expect(nonOverlapping(state, 'a\nbase\nc\n')).toEqual([]);
});

test('applyNonOverlapping keeps a server insertion between two local insertions', ({
  onTestFinished,
}) => {
  const view = new EditorView({ state: stateOf('L1\na\n\nb\n\nL0\n', 'a\n\nR0\nb\n\n') });
  onTestFinished(() => view.destroy());

  applyNonOverlapping(view, 'a\n\nb\n\n');

  expect(view.state.doc.toString()).toBe('L1\na\n\nR0\nb\n\nL0\n');
  expect(countChunks(view.state)).toBe(0);
});
