import { afterEach, expect, test } from 'vitest';
import type { Extension as CmExtension } from '@codemirror/state';
import { EditorState } from '@codemirror/state';
import { ensureSyntaxTree } from '@codemirror/language';
import { EditorView } from '@codemirror/view';
import type { EditorExtension, EditorExtensionParams, OrgNoteApi } from 'orgnote-api';
import { getLastParsedOrgNode, orgMode } from 'src/utils/org-editor/parser';
import { orgFoldingExtension } from './index';

const views: EditorView[] = [];

afterEach(() => {
  views.splice(0).forEach((view) => {
    view.dom.parentElement?.remove();
    view.destroy();
  });
});

const loadFoldingExtension = async (): Promise<EditorExtension> => {
  let added: EditorExtension | undefined;
  const api = {
    utils: { applyScopedStyles: () => {} },
    core: { useEditor: () => ({ addExtensions: (ext: EditorExtension) => (added = ext) }) },
  } as unknown as OrgNoteApi;
  await orgFoldingExtension.onMounted?.(api);
  if (!added) throw new Error('Expected the folding extension to add an editor extension');
  return added;
};

const createEditor = (doc: string, folding: CmExtension): EditorView => {
  const view = new EditorView({
    parent: document.body.appendChild(document.createElement('div')),
    state: EditorState.create({ doc, extensions: [orgMode(), folding] }),
  });
  views.push(view);
  return view;
};

const countFoldControls = (view: EditorView): number => {
  let count = 0;
  view.state.facet(EditorView.decorations).forEach((source) => {
    const decorations = typeof source === 'function' ? source(view) : source;
    decorations.between(0, view.state.doc.length, (_from, _to, value) => {
      if (value.spec.widget?.constructor.name === 'FoldTriggerWidget') count += 1;
    });
  });
  return count;
};

test('folding controls appear for headings parsed after the first, partial parse', async () => {
  const doc = `${'plain line\n'.repeat(1000)}* Fake heading\nbody\n`;
  const folding = await loadFoldingExtension();
  const params = {
    orgNodeGetter: () => getLastParsedOrgNode(),
    readonly: false,
    showSpecialSymbols: false,
    dynamicComponent: { mount: () => ({ destroy: () => {} }) },
  } as unknown as EditorExtensionParams;
  const view = createEditor(doc, folding(params) as CmExtension);
  expect(countFoldControls(view)).toBe(0);

  ensureSyntaxTree(view.state, doc.length, 5000);
  view.dispatch({});

  expect(getLastParsedOrgNode()?.end).toBe(doc.length);
  expect(countFoldControls(view)).toBe(1);
});
