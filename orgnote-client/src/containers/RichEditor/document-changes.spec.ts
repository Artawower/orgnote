import { afterEach, expect, test } from 'vitest';
import { ChangeSet, EditorState, Transaction } from '@codemirror/state';
import { ensureSyntaxTree } from '@codemirror/language';
import { EditorView, runScopeHandlers } from '@codemirror/view';
import { history, undo } from '@codemirror/commands';
import { reactive } from 'vue';
import type { EditorExtension, MultilineEmbeddedWidget, OrgNoteApi } from 'orgnote-api';
import { NodeType } from 'orgnote-api/parser';
import { getLastParsedOrgNode, orgMode } from 'src/utils/org-editor/parser';
import { createOrgEditing } from 'src/utils/org-editing';
import { orgSmartEditingExtension } from 'src/extensions/org-smart-editing';
import {
  getPropertyEditPosition,
  getPropertyWidgetRange,
} from 'src/extensions/org-property-drawer/property-source';
import { multilineWidgetsFacet, orgNodeGetterFacet } from './facets';
import { createMultilineWidgetsField } from './widgets/multiline-widgets';
import { documentChanges } from './document-changes';

const NOTE = ':PROPERTIES:\n:ID: fake-id\n:END:\n#+TITLE: Fake note\n* Fake heading\nbody';
const HEADING_END = NOTE.indexOf('\nbody');

const apply = (current: string, next: string): string =>
  ChangeSet.of(documentChanges(current, next), current.length).apply(EditorState.create({ doc: current }).doc).toString();

const mapCaret = (current: string, next: string, caret: number): number =>
  ChangeSet.of(documentChanges(current, next), current.length).mapPos(caret);

test('documentChanges reproduces the next document', () => {
  const cases: Array<[string, string]> = [
    ['abc', 'abc'],
    ['abc', 'abXc'],
    ['aaa', 'aaaa'],
    ['abc', ''],
    ['', 'new'],
    ['one\ntwo\nthree', 'one\n2\nthree\nfour'],
    ['x😀abc', 'x😁zbc'],
  ];
  cases.forEach(([current, next]) => expect(apply(current, next)).toBe(next));
});

test('documentChanges returns no changes for identical documents', () => {
  expect(documentChanges(NOTE, NOTE)).toEqual([]);
});

test('documentChanges keeps the caret between two separate external edits', () => {
  const next = `${NOTE.replace('fake-id', 'new-id')} extra`;

  expect(mapCaret(NOTE, next, HEADING_END)).toBe(HEADING_END - 1);
});

test('documentChanges never splits a surrogate pair at the start of a change', () => {
  const changes = documentChanges('x😀abc', 'x😁zbc');

  expect(changes).toEqual([{ from: 1, to: 4, insert: '😁z' }]);
});

test('documentChanges never splits a surrogate pair at the end of a change', () => {
  const changes = documentChanges('a😀', 'b🨀');

  expect(changes).toEqual([{ from: 0, to: 3, insert: 'b🨀' }]);
});

const views: EditorView[] = [];

afterEach(() => {
  views.splice(0).forEach((view) => view.destroy());
});

const propertyDrawerWidget: MultilineEmbeddedWidget = {
  id: 'fake-property-drawer',
  suppressEdit: true,
  ignoreEvent: true,
  rangeBuilder: getPropertyWidgetRange,
  editPositionBuilder: getPropertyEditPosition,
  widgetBuilder: ({ wrap }) => {
    wrap.textContent = 'properties';
    return { destroy: () => {} };
  },
};

const smartEnterExtension = async (): Promise<EditorExtension> => {
  let mounted: EditorExtension | undefined;
  const api = {
    core: {
      useExtensions: () => ({ getExtensionConfig: () => reactive({}) }),
      useEditor: () => ({ addExtensions: (ext: EditorExtension) => (mounted = ext) }),
    },
  } as unknown as OrgNoteApi;
  await orgSmartEditingExtension.onMounted?.(api);
  return mounted!;
};

const createNoteEditor = async (doc: string): Promise<EditorView> => {
  const editorViewRef = { current: null as EditorView | null };
  const smartEnter = await smartEnterExtension();
  const view = new EditorView({
    parent: document.body.appendChild(document.createElement('div')),
    state: EditorState.create({
      doc,
      extensions: [
        history(),
        orgMode(),
        orgNodeGetterFacet.of(() => getLastParsedOrgNode()),
        multilineWidgetsFacet.of({ [NodeType.PropertyDrawer]: [propertyDrawerWidget] }),
        createMultilineWidgetsField(editorViewRef),
        smartEnter({ orgNodeGetter: () => getLastParsedOrgNode() } as never),
      ],
    }),
  });
  editorViewRef.current = view;
  views.push(view);
  return view;
};

const reparse = (view: EditorView): void => {
  ensureSyntaxTree(view.state, view.state.doc.length, 5000);
  view.dispatch({});
};

const syncExternal = (view: EditorView, next: string): void => {
  view.dispatch({
    changes: documentChanges(view.state.doc.toString(), next),
    annotations: Transaction.addToHistory.of(false),
  });
  reparse(view);
};

const pressEnter = (view: EditorView): void => {
  runScopeHandlers(view, new KeyboardEvent('keydown', { key: 'Enter' }), 'editor');
};

test('Enter after an external two-sided reload stays in the heading with a property drawer widget', async () => {
  const view = await createNoteEditor(NOTE);
  reparse(view);
  view.dispatch({ selection: { anchor: HEADING_END } });
  const next = `${NOTE.replace('fake-id', 'new-id')} extra`;

  syncExternal(view, next);
  pressEnter(view);

  expect(view.state.doc.toString()).toBe(next.replace('* Fake heading', '* Fake heading\n'));
  expect(view.state.selection.main.head).toBe(HEADING_END);
});

test('headline command after an external reload prefixes the caret line', async () => {
  const doc = `${NOTE}\nplain line`;
  const view = await createNoteEditor(doc);
  reparse(view);
  view.dispatch({ selection: { anchor: doc.indexOf('\nplain line') } });
  const next = doc.replace('fake-id', 'new-id');

  syncExternal(view, next);
  createOrgEditing(view, getLastParsedOrgNode() ?? undefined).toggleHeadline();

  expect(view.state.doc.toString()).toBe(next.replace('\nbody', '\n* body'));
});

test('undo after an external reload reverts only the local edit', async () => {
  const view = await createNoteEditor(NOTE);
  reparse(view);
  view.dispatch({ changes: { from: HEADING_END, insert: '!' } });
  const local = view.state.doc.toString();
  const next = `${local.replace('fake-id', 'new-id')} extra`;

  syncExternal(view, next);
  undo(view);

  expect(view.state.doc.toString()).toBe(`${NOTE.replace('fake-id', 'new-id')} extra`);
});
