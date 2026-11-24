import { afterEach, expect, test, vi } from 'vitest';
import type { Extension } from '@codemirror/state';
import { EditorState } from '@codemirror/state';
import { ensureSyntaxTree, syntaxTreeAvailable } from '@codemirror/language';
import type { DecorationSet } from '@codemirror/view';
import { EditorView } from '@codemirror/view';
import { NodeType } from 'orgnote-api/parser';
import type { MultilineEmbeddedWidget } from 'orgnote-api';
import { getLastParsedOrgNode, orgMode } from 'src/utils/org-editor/parser';
import {
  lineClassesFacet,
  multilineWidgetsFacet,
  orgNodeGetterFacet,
  readonlyFacet,
} from '../facets';
import { createMultilineWidgetsField } from './multiline-widgets';
import { orgLineDecoration } from './org-line-decorations';

const PLAIN_LINES = 'plain line\n'.repeat(1000);

const quoteWidget: MultilineEmbeddedWidget = {
  id: 'fake-quote-widget',
  widgetBuilder: ({ wrap }) => {
    wrap.textContent = 'quote';
    return { destroy: () => {} };
  },
};

const views: EditorView[] = [];

afterEach(() => {
  views.splice(0).forEach((view) => {
    view.dom.parentElement?.remove();
    view.destroy();
  });
});

const countDecorations = (decorations: DecorationSet | undefined, doc: string): number => {
  let count = 0;
  decorations?.between(0, doc.length, () => void (count += 1));
  return count;
};

/** An editor over a note too long for its first parse, which stops early. */
const createEditor = (doc: string, extensions: Extension[]): EditorView => {
  const view = new EditorView({
    parent: document.body.appendChild(document.createElement('div')),
    state: EditorState.create({
      doc,
      extensions: [orgMode(), orgNodeGetterFacet.of(() => getLastParsedOrgNode()), extensions],
    }),
  });
  views.push(view);
  expect(getLastParsedOrgNode()?.end).toBeLessThan(doc.length);
  return view;
};

/** Finish the parse in the background: no edit, selection change or reconfiguration. */
const completeBackgroundParse = (view: EditorView): void => {
  ensureSyntaxTree(view.state, view.state.doc.length, 5000);
  view.dispatch({});
  expect(getLastParsedOrgNode()?.end).toBe(view.state.doc.length);
};

test('multiline widgets appear once a background parse completes without an edit', () => {
  const doc = `#+begin_quote\nquoted\n#+end_quote\n${PLAIN_LINES}`;
  const editorViewRef = { current: null as EditorView | null };
  const field = createMultilineWidgetsField(editorViewRef);
  const view = createEditor(doc, [
    readonlyFacet.of(true),
    multilineWidgetsFacet.of({ [NodeType.QuoteBlock]: [quoteWidget] }),
    field,
  ]);
  editorViewRef.current = view;
  expect(countDecorations(view.state.field(field), doc)).toBe(0);

  completeBackgroundParse(view);

  expect(countDecorations(view.state.field(field), doc)).toBe(1);
});

test('line decorations cover the rest of the note once a background parse completes', () => {
  const doc = `${PLAIN_LINES}* Fake heading\n`;
  const view = createEditor(doc, [
    lineClassesFacet.of({ [NodeType.Headline]: [{ id: 'fake-line', class: 'fake-line' }] }),
    orgLineDecoration,
  ]);
  expect(countDecorations(view.plugin(orgLineDecoration)?.decorations, doc)).toBe(0);

  completeBackgroundParse(view);

  expect(countDecorations(view.plugin(orgLineDecoration)?.decorations, doc)).toBe(1);
});

/** Longer than CodeMirror's parse-ahead: its viewport plus 100,000 characters. */
const BEYOND_PARSE_AHEAD = 'plain line\n'.repeat(20000);

test('multiline widgets appear in a note longer than the parse-ahead without forcing a parse', async () => {
  const doc = `#+begin_quote\nquoted\n#+end_quote\n${BEYOND_PARSE_AHEAD}`;
  const editorViewRef = { current: null as EditorView | null };
  const field = createMultilineWidgetsField(editorViewRef);
  const view = createEditor(doc, [
    readonlyFacet.of(true),
    multilineWidgetsFacet.of({ [NodeType.QuoteBlock]: [quoteWidget] }),
    field,
  ]);
  editorViewRef.current = view;

  await vi.waitFor(() => expect(syntaxTreeAvailable(view.state)).toBe(true), { timeout: 4000 });

  expect(getLastParsedOrgNode()?.end).toBe(doc.length);
  expect(countDecorations(view.state.field(field), doc)).toBe(1);
});
