import { syntaxTree } from '@codemirror/language';
import type { EditorState } from '@codemirror/state';
import type { OrgNode } from 'orgnote-api/parser';

interface StateChange {
  state: EditorState;
  startState: EditorState;
}

export const syntaxTreeChanged = ({ state, startState }: StateChange): boolean =>
  syntaxTree(state) !== syntaxTree(startState);

export const coversDocument = (root: OrgNode, state: EditorState): boolean =>
  root.end >= state.doc.length;
