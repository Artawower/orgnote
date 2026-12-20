import type { EditorState, Extension } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import type { OrgNode } from 'orgnote-api/parser';
import { api } from 'src/boot/api';

export interface ActiveContextBridgeOptions {
  editorViewGetter: () => EditorView | undefined;
  filePathGetter?: () => string | undefined;
  getOrgNode: () => OrgNode | null;
}

export const selectionContext = (
  state: EditorState,
): { cursorPosition: number; selection: string } => {
  const { from, to, head } = state.selection.main;
  return { cursorPosition: head, selection: from !== to ? state.sliceDoc(from, to) : '' };
};

export const createActiveContextExtensions = (opts: ActiveContextBridgeOptions): Extension[] => {
  const editorStore = api.core.useEditor();

  const cursorTracker: Extension = EditorView.updateListener.of((update) => {
    if (!update.selectionSet && !update.docChanged) return;
    editorStore.updateActiveContext(selectionContext(update.state));
  });

  const focusHandler: Extension = EditorView.domEventHandlers({
    focus: (_event, view) => {
      editorStore.setActiveContext({
        orgNode: opts.getOrgNode(),
        ...selectionContext(view.state),
        editorViewGetter: opts.editorViewGetter,
        filePath: opts.filePathGetter?.(),
        focused: true,
      });
      return false;
    },
    blur: () => {
      editorStore.updateActiveContext({ focused: false });
      return false;
    },
    touchstart: (evt, view) => {
      const { from, to } = view.state.selection.main;
      if (from !== to) evt.stopPropagation();
      return false;
    },
    touchmove: (evt, view) => {
      const { from, to } = view.state.selection.main;
      if (from !== to) evt.stopPropagation();
      return false;
    },
  });

  return [cursorTracker, focusHandler];
};
