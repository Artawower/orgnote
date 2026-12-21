import type { Extension } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { mobileOnly } from 'src/utils/platform-specific';
import { EDITOR_BOTTOM_PANEL_SELECTOR } from 'src/constants/editor-bottom-panel';
import type { InlineEmbeddedWidgets, MultilineEmbeddedWidgets, OrgLineClasses } from 'orgnote-api';
import {
  inlineWidgetsFacet,
  lineClassesFacet,
  multilineWidgetsFacet,
  orgNodeGetterFacet,
  readonlyFacet,
  type OrgNodeGetter,
} from './facets';
import { orgInlineWidgets, orgLineDecoration, readOnlyTransactionFilter } from './widgets';
import { createMultilineWidgetsField } from './widgets/multiline-widgets';

export const createWidgetExtensions = (editorViewRef: {
  current: EditorView | null;
}): Extension[] => [
  readOnlyTransactionFilter,
  orgInlineWidgets,
  createMultilineWidgetsField(editorViewRef),
  orgLineDecoration,
];

export const createFacetExtensions = (
  getOrgNode: OrgNodeGetter,
  readonly: boolean,
  inlineWidgets: InlineEmbeddedWidgets,
  multilineWidgets: MultilineEmbeddedWidgets,
  lineClasses: OrgLineClasses,
): Extension[] => [
  orgNodeGetterFacet.of(getOrgNode),
  readonlyFacet.of(readonly),
  inlineWidgetsFacet.of(inlineWidgets),
  multilineWidgetsFacet.of(multilineWidgets),
  lineClassesFacet.of(lineClasses),
];

export const mobilePredictiveTyping = mobileOnly(
  (): Extension =>
    EditorView.contentAttributes.of({
      autocorrect: 'on',
      autocapitalize: 'sentences',
      spellcheck: 'true',
      writingsuggestions: 'true',
    }),
  [],
);

const CARET_GAP = 8;

export const editorScrollMargins = EditorView.scrollMargins.of((view) => {
  const panel = view.dom.ownerDocument.querySelector(EDITOR_BOTTOM_PANEL_SELECTOR);
  if (!panel) return null;

  const overlay = panel.getBoundingClientRect();
  const editor = view.scrollDOM.getBoundingClientRect();
  if (!overlay.height || overlay.top >= editor.bottom || overlay.bottom <= editor.top) return null;
  return { bottom: editor.bottom - overlay.top + CARET_GAP };
});
