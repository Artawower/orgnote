import { afterEach, expect, test } from 'vitest';
import { EditorState } from '@codemirror/state';
import { ensureSyntaxTree } from '@codemirror/language';
import type { DecorationSet } from '@codemirror/view';
import { EditorView } from '@codemirror/view';
import { NodeType } from 'orgnote-api/parser';
import type { MultilineEmbeddedWidget } from 'orgnote-api';
import { getLastParsedOrgNode, orgMode } from 'src/utils/org-editor/parser';
import { FAKE_CODE_NODE, SteppedFakeParser } from '../../../../test/fake-code-parsers';
import { multilineWidgetsFacet, orgNodeGetterFacet, readonlyFacet } from '../facets';
import { createMultilineWidgetsField } from './multiline-widgets';

const NESTED_PARSE_ADVANCES = 50;
const ENOUGH_TIME_MS = 10_000;

const SOURCE_CODE = 'let value = 1;';
const SOURCE_BLOCK = `#+begin_src fake\n${SOURCE_CODE}\n#+end_src\n`;
const QUOTE_BLOCK = '#+begin_quote\nquoted\n#+end_quote\n';
const DOC = `* Fake heading\n${SOURCE_BLOCK}${QUOTE_BLOCK}${'plain line\n'.repeat(1000)}`;

const fakeWidget = (id: string): MultilineEmbeddedWidget => ({
  id,
  widgetBuilder: ({ wrap }) => {
    wrap.textContent = id;
    return { destroy: () => {} };
  },
});

const views: EditorView[] = [];

afterEach(() => {
  views.splice(0).forEach((view) => {
    view.dom.parentElement?.remove();
    view.destroy();
  });
});

const createEditor = (): { view: EditorView; field: ReturnType<typeof createMultilineWidgetsField> } => {
  const editorViewRef = { current: null as EditorView | null };
  const field = createMultilineWidgetsField(editorViewRef);
  const view = new EditorView({
    parent: document.body.appendChild(document.createElement('div')),
    state: EditorState.create({
      doc: DOC,
      extensions: [
        orgMode({ wrap: { fake: new SteppedFakeParser(NESTED_PARSE_ADVANCES) } }),
        orgNodeGetterFacet.of(() => getLastParsedOrgNode()),
        readonlyFacet.of(true),
        multilineWidgetsFacet.of({
          [NodeType.SrcBlock]: [fakeWidget('fake-src-widget')],
          [NodeType.QuoteBlock]: [fakeWidget('fake-quote-widget')],
        }),
        field,
      ],
    }),
  });
  editorViewRef.current = view;
  views.push(view);
  return { view, field };
};

const completeParse = (view: EditorView): void => {
  ensureSyntaxTree(view.state, view.state.doc.length, ENOUGH_TIME_MS);
  view.dispatch({});
};

const widgetIds = (decorations: DecorationSet, length: number): string[] => {
  const ids: string[] = [];
  decorations.between(0, length, (_from, _to, value) => {
    const id = value.spec.widget?.multilineWidget?.id;
    if (id) ids.push(id);
  });
  return ids;
};

const fakeCodeTexts = (view: EditorView): string[] => {
  const texts: string[] = [];
  ensureSyntaxTree(view.state, view.state.doc.length)?.iterate({
    enter: (node) => {
      if (node.name === FAKE_CODE_NODE) texts.push(view.state.sliceDoc(node.from, node.to));
    },
  });
  return texts;
};

test('nested language parse and block widgets both appear after a stepped parse', () => {
  const { view, field } = createEditor();

  completeParse(view);

  expect(fakeCodeTexts(view)).toEqual([SOURCE_CODE]);
  expect(widgetIds(view.state.field(field), view.state.doc.length)).toEqual([
    'fake-src-widget',
    'fake-quote-widget',
  ]);
});

test('nested language parse and block widgets follow an edit inside the source block', () => {
  const { view, field } = createEditor();
  completeParse(view);
  const insertAt = DOC.indexOf('let value');

  view.dispatch({ changes: { from: insertAt, insert: 'let added = 2;\n' } });
  completeParse(view);

  expect(fakeCodeTexts(view)).toEqual([`let added = 2;\n${SOURCE_CODE}`]);
  expect(widgetIds(view.state.field(field), view.state.doc.length)).toEqual([
    'fake-src-widget',
    'fake-quote-widget',
  ]);
});
