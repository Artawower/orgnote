import { history, undo } from '@codemirror/commands';
import { EditorState } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import type { MultipleCompletionConfig, OrgNoteApi } from 'orgnote-api';
import { afterEach, expect, test, vi } from 'vitest';
import { insertTag } from './tag-command';

let view: EditorView;

afterEach(() => view.destroy());

const edit = async (
  doc: string,
  interact: (config: MultipleCompletionConfig<string>) => void | Promise<void>,
  position?: number,
) => {
  view = new EditorView({ state: EditorState.create({ extensions: [history()] }) });
  view.dispatch({ changes: { from: 0, insert: doc } });
  const openMultiple = vi.fn(interact);
  const api = {
    core: {
      useEditor: () => ({ activeContext: { editorViewGetter: () => view } }),
      useFileMeta: () => ({ getTagsStats: async () => [{ tag: 'work' }, { tag: 'home' }] }),
      useCompletion: () => ({ openMultiple, close: vi.fn() }),
    },
  } as unknown as OrgNoteApi;
  await insertTag(api, position);
  expect(openMultiple).toHaveBeenCalledOnce();
};

const text = () => view.state.doc.toString();

test('insertTag edits untitled notes immediately and groups the picker session for undo', async () => {
  await edit('Body', ({ onChange }) => {
    expect(text()).toBe('Body');
    onChange?.(['work']);
    expect(text()).toBe('#+FILETAGS: :work:\nBody');
    onChange?.(['work', 'home']);
    expect(text()).toBe('#+FILETAGS: :work:home:\nBody');
  });
  expect(undo(view)).toBe(true);
  expect(text()).toBe('Body');
});

test('insertTag inserts after the title and removes the keyword with its last tag', async () => {
  const original = '#+TITLE: Example\nBody';
  await edit(original, ({ onChange }) => {
    onChange?.(['work']);
    expect(text()).toBe('#+TITLE: Example\n#+FILETAGS: :work:\nBody');
    onChange?.([]);
  });
  expect(text()).toBe(original);
});

test('insertTag preselects all file tags and keeps heading tags separate', async () => {
  await edit('#+filetags: :one:\n#+FILETAGS: :two:\n* Task :local:', ({ initialSelection, onChange }) => {
    expect(initialSelection).toEqual(['one', 'two']);
    onChange?.(['two']);
    expect(text()).toBe('#+filetags: :two:\n* Task :local:');
    onChange?.([]);
  });
  expect(text()).toBe('* Task :local:');
});

test('insertTag edits only the clicked heading and can re-add tags after clearing', async () => {
  const doc = '* First :a:\n** Second :b:\nBody';
  await edit(doc, ({ initialSelection, onChange }) => {
    expect(initialSelection).toEqual(['b']);
    onChange?.([]);
    expect(text()).toBe('* First :a:\n** Second\nBody');
    onChange?.(['home']);
  }, doc.indexOf(':b:'));
  expect(text()).toBe('* First :a:\n** Second :home:\nBody');
});

test('insertTag searches, creates valid new tags and keeps them available when filtering', async () => {
  await edit('', async ({ itemsGetter, onChange }) => {
    const matches = async (query: string) => (await itemsGetter(query)).result.map((c) => c.data);
    expect(await matches('wo')).toEqual(['work', 'wo']);
    expect(await matches('two words')).toEqual([]);
    expect(await matches(':bad:')).toEqual([]);
    expect(await matches('новый')).toEqual(['новый']);
    onChange?.(['новый']);
    expect(await matches('')).toContain('новый');
  });
  expect(text()).toBe('#+FILETAGS: :новый:');
});

test('insertTag leaves the root property drawer first in a note without a title', async () => {
  const drawer = ':PROPERTIES:\n:ID: example\n:END:';
  await edit(`${drawer}\nBody`, ({ onChange }) => onChange?.(['home']));
  expect(text()).toBe(`${drawer}\n#+FILETAGS: :home:\nBody`);
});

test('insertTag never applies stale offsets after an external edit', async () => {
  await edit('Body', ({ onChange }) => {
    view.dispatch({ changes: { from: 0, insert: 'New ' } });
    onChange?.(['home']);
  });
  expect(text()).toBe('New Body');
});
