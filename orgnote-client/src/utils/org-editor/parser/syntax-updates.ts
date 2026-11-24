import { syntaxTree } from '@codemirror/language';
import type { EditorState } from '@codemirror/state';
import type { OrgNode } from 'orgnote-api/parser';

interface StateChange {
  state: EditorState;
  startState: EditorState;
}

/**
 * True when an update brings a new syntax tree, such as a background parse
 * that finished without a document or selection change.
 */
export const syntaxTreeChanged = ({ state, startState }: StateChange): boolean =>
  syntaxTree(state) !== syntaxTree(startState);

/** True when `root` covers the whole document, not a stopped partial parse. */
export const coversDocument = (root: OrgNode, state: EditorState): boolean =>
  root.end >= state.doc.length;
