import { EditorView } from '@codemirror/view';
import { Transaction } from '@codemirror/state';
import { api } from 'src/boot/api';
import { useEditorState, type UseEditorStateOptions } from './use-editor-state';
import { setCursorToEOF } from './use-cursor';
import { documentChanges } from './document-changes';
import { selectionContext } from './use-active-context';

export type UseEditorViewOptions = Omit<UseEditorStateOptions, 'editorViewGetter'>;

export const useEditorView = (options: UseEditorViewOptions) => {
  let editorView: EditorView | undefined;
  let currentDocumentKey: string | undefined;

  const getEditorView = () => editorView;
  const editorStore = api.core.useEditor();

  const {
    orgNode,
    createState,
    reconfigureReadonly,
    reconfigureWidgets,
    setupWidgetsWatcher,
    setupScrollMarginsWatcher,
    setEditorView,
  } = useEditorState({
    ...options,
    editorViewGetter: getEditorView,
  });

  const resetState = (content: string): void => {
    if (!editorView) return;
    editorView.setState(createState(content));
  };

  const refreshActiveContext = (): void => {
    if (!editorView) return;
    const isActiveEditor = editorStore.activeContext?.editorViewGetter === getEditorView;
    if (!isActiveEditor) return;

    editorStore.setActiveContext({
      orgNode: orgNode.value,
      ...selectionContext(editorView.state),
      editorViewGetter: getEditorView,
      filePath: options.filePathGetter?.(),
      focused: editorView.hasFocus,
    });
  };

  const initView = (parent: HTMLElement, content: string, documentKey?: string): EditorView => {
    currentDocumentKey = documentKey;
    editorView = new EditorView({
      state: createState(content),
      parent,
    });

    setEditorView(editorView);
    reconfigureWidgets(editorView);
    setupWidgetsWatcher(getEditorView);
    setupScrollMarginsWatcher(getEditorView);

    editorView.focus();
    return editorView;
  };

  const destroyView = (): void => {
    const isActiveEditor = editorStore.activeContext?.editorViewGetter === getEditorView;
    if (isActiveEditor) {
      editorStore.clearActiveContext();
    }
    editorView?.destroy();
    editorView = undefined;
    currentDocumentKey = undefined;
    setEditorView(null);
  };

  const updateContent = (content: string): void => {
    if (!editorView) return;

    const currentContent = editorView.state.doc.toString();
    const nextContent = editorView.state.toText(content).toString();
    if (currentContent === nextContent) return;

    editorView.dispatch({
      changes: documentChanges(currentContent, nextContent),
      annotations: Transaction.addToHistory.of(false),
    });
  };

  const syncDocument = (content: string, documentKey?: string): void => {
    if (!editorView) return;

    const isDocumentChanged = documentKey !== undefined && documentKey !== currentDocumentKey;
    const isExternalLoad = !editorView.state.doc.length && content.length > 0;

    if (!isDocumentChanged && !isExternalLoad) {
      updateContent(content);
      return;
    }

    currentDocumentKey = documentKey;
    resetState(content);
    setCursorToEOF(editorView);
    setEditorView(editorView);
    reconfigureWidgets(editorView);
    refreshActiveContext();
  };

  const setReadonly = (value: boolean): void => {
    if (!editorView) return;
    reconfigureReadonly(editorView, value);
    reconfigureWidgets(editorView, value);
  };

  return {
    orgNode,
    getEditorView,
    initView,
    destroyView,
    updateContent,
    syncDocument,
    setReadonly,
  };
};
