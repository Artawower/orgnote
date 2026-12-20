import { EditorState } from '@codemirror/state';
import { undoDepth, history, historyKeymap, insertNewlineAndIndent } from '@codemirror/commands';
import { keymap } from '@codemirror/view';
import { beforeEach, expect, test, vi } from 'vitest';

const clearActiveContext = vi.fn();
const setActiveContext = vi.fn();
const updateActiveContext = vi.fn();
const editorStore = {
  activeContext: {
    editorViewGetter: undefined as (() => unknown) | undefined,
  },
  clearActiveContext,
  setActiveContext,
  updateActiveContext,
};

vi.mock('src/boot/api', () => ({
  api: {
    core: {
      useEditor: () => editorStore,
    },
  },
}));

vi.mock('./use-editor-state', () => ({
  useEditorState: (options: { filePathGetter?: () => string | undefined }) => ({
    orgNode: { value: null },
    createState: (content: string) =>
      EditorState.create({
        doc: content,
        extensions: [history(), keymap.of(historyKeymap)],
      }),
    reconfigureReadonly: vi.fn(),
    reconfigureWidgets: vi.fn(),
    setupWidgetsWatcher: vi.fn(),
    setupScrollMarginsWatcher: vi.fn(),
    setEditorView: vi.fn(),
    filePathGetter: options.filePathGetter,
  }),
}));

beforeEach(() => {
  vi.clearAllMocks();
  editorStore.activeContext.editorViewGetter = undefined;
  document.body.textContent = '';
});

test('syncDocument does not add async initial load to RichEditor history when document key unchanged', async () => {
  const { useEditorView } = await import('./use-editor-view');
  const container = document.createElement('div');
  document.body.appendChild(container);

  const { initView, syncDocument, getEditorView, destroyView } = useEditorView({
    filePathGetter: () => '/notes/first.org',
    onContentUpdate: vi.fn(),
  });

  initView(container, '', 'note-1');
  editorStore.activeContext.editorViewGetter = getEditorView;
  const view = getEditorView()!;

  expect(view.state.doc.toString()).toBe('');
  expect(undoDepth(view.state)).toBe(0);

  syncDocument('loaded content', 'note-1');

  expect(view.state.doc.toString()).toBe('loaded content');
  expect(undoDepth(view.state)).toBe(0);

  destroyView();
});

test('syncDocument resets RichEditor history when document key changes', async () => {
  const { useEditorView } = await import('./use-editor-view');
  const container = document.createElement('div');
  document.body.appendChild(container);
  let currentFilePath = '/notes/first.org';

  const { initView, syncDocument, getEditorView, destroyView } = useEditorView({
    filePathGetter: () => currentFilePath,
    onContentUpdate: vi.fn(),
  });

  initView(container, 'first note', 'note-1');
  editorStore.activeContext.editorViewGetter = getEditorView;
  const view = getEditorView()!;
  view.dispatch({ changes: { from: view.state.doc.length, insert: ' changed' } });

  expect(undoDepth(view.state)).toBeGreaterThan(0);

  currentFilePath = '/notes/second.org';
  syncDocument('second note', 'note-2');

  expect(view.state.doc.toString()).toBe('second note');
  expect(undoDepth(view.state)).toBe(0);
  expect(setActiveContext).toHaveBeenCalledWith(
    expect.objectContaining({ filePath: '/notes/second.org' }),
  );

  destroyView();
});

const NOTE_WITH_PROPERTY_DRAWER = ':PROPERTIES:\n:ID: fake-id\n:END:\n#+TITLE: Fake note\n';

const mountEditorView = async (content: string, documentKey: string) => {
  const { useEditorView } = await import('./use-editor-view');
  const container = document.createElement('div');
  document.body.appendChild(container);
  const editor = useEditorView({ filePathGetter: () => '/notes/fake.org', onContentUpdate: vi.fn() });
  editor.initView(container, content, documentKey);
  editorStore.activeContext.editorViewGetter = editor.getEditorView;
  return { ...editor, view: editor.getEditorView()! };
};

test('syncDocument puts the caret at the end when another note opens in a mounted editor', async () => {
  const { syncDocument, view, destroyView } = await mountEditorView('first note', 'note-1');

  syncDocument(NOTE_WITH_PROPERTY_DRAWER, 'note-2');
  insertNewlineAndIndent(view);

  expect(view.state.doc.toString()).toBe(`${NOTE_WITH_PROPERTY_DRAWER}\n`);
  expect(view.state.selection.main.head).toBe(NOTE_WITH_PROPERTY_DRAWER.length + 1);
  destroyView();
});

test('syncDocument puts the caret at the end when a note loads asynchronously', async () => {
  const { syncDocument, view, destroyView } = await mountEditorView('', 'note-1');

  syncDocument(NOTE_WITH_PROPERTY_DRAWER, 'note-1');
  insertNewlineAndIndent(view);

  expect(view.state.doc.toString()).toBe(`${NOTE_WITH_PROPERTY_DRAWER}\n`);
  expect(view.state.selection.main.head).toBe(NOTE_WITH_PROPERTY_DRAWER.length + 1);
  destroyView();
});

test('syncDocument stores the live caret in the active context after a reset', async () => {
  const { syncDocument, destroyView } = await mountEditorView('first note', 'note-1');

  syncDocument(NOTE_WITH_PROPERTY_DRAWER, 'note-2');

  expect(setActiveContext).toHaveBeenLastCalledWith(
    expect.objectContaining({ cursorPosition: NOTE_WITH_PROPERTY_DRAWER.length, selection: '' }),
  );
  destroyView();
});

test('syncDocument keeps the caret in place when an external change reloads the note', async () => {
  const content = `${NOTE_WITH_PROPERTY_DRAWER}* Fake heading\nbody`;
  const { syncDocument, view, destroyView } = await mountEditorView(content, 'note-1');
  const headingEnd = content.indexOf('\nbody');
  view.dispatch({ selection: { anchor: headingEnd } });

  syncDocument(`${content} changed`, 'note-1');
  insertNewlineAndIndent(view);

  expect(view.state.doc.toString()).toBe(`${NOTE_WITH_PROPERTY_DRAWER}* Fake heading\n\nbody changed`);
  expect(view.state.selection.main.head).toBe(headingEnd + 1);
  destroyView();
});

test('syncDocument ignores a reload that only changes line endings', async () => {
  const content = 'first\nsecond';
  const { syncDocument, view, destroyView } = await mountEditorView(content, 'note-1');
  const stateBefore = view.state;

  syncDocument('first\r\nsecond', 'note-1');

  expect(view.state).toBe(stateBefore);
  destroyView();
});

test('syncDocument applies a CRLF reload without adding blank lines', async () => {
  const { syncDocument, view, destroyView } = await mountEditorView('first\nsecond', 'note-1');

  syncDocument('first\r\nsecond\r\nthird', 'note-1');

  expect(view.state.doc.toString()).toBe('first\nsecond\nthird');
  destroyView();
});

test('syncDocument keeps external changes out of undo history', async () => {
  const { syncDocument, view, destroyView } = await mountEditorView('first note', 'note-1');

  syncDocument('first note changed', 'note-1');

  expect(view.state.doc.toString()).toBe('first note changed');
  expect(undoDepth(view.state)).toBe(0);
  destroyView();
});
