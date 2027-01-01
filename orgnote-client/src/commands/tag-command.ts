import { isolateHistory } from '@codemirror/commands';
import { ChangeSet, type ChangeSpec, type Text } from '@codemirror/state';
import type { EditorView } from '@codemirror/view';
import { I18N, type OrgNoteApi } from 'orgnote-api';
import { NodeType, type OrgNode, walkTree } from 'orgnote-api/parser';
import { isPresent } from 'orgnote-api/utils';
import { i18n } from 'src/boot/i18n';
import {
  buildFileTagsKeyword,
  formatTags,
  isFileTagsKeyword,
  isKeyword,
  OrgKeyword,
} from 'src/extensions/org-keyword-overlay/utils';
import {
  getPropertyWidgetRange,
  isRootPropertySequenceStart,
} from 'src/extensions/org-property-drawer/property-source';
import { orgTreeOf } from 'src/utils/org-editor/parser';
import { openTagPicker } from 'src/utils/org-tag-completion';

interface TagTarget {
  placeholder: I18N;
  tags: string[];
  changes: (tags: string[]) => ChangeSpec;
}

const insertFileTags = (root: OrgNode, doc: Text, tags: string[]): ChangeSpec => {
  if (!tags.length) return [];
  const title = root.childrenList.find(isKeyword(OrgKeyword.Title));
  const drawer = root.childrenList.find(
    (node) => node.is(NodeType.PropertyDrawer) || isRootPropertySequenceStart(node),
  );
  const after = title?.end ?? (drawer && getPropertyWidgetRange(drawer).to);
  const keyword = buildFileTagsKeyword(tags);
  if (isPresent(after)) return { from: doc.lineAt(after).to, insert: `\n${keyword}` };
  return { from: 0, insert: doc.length ? `${keyword}\n` : keyword };
};

const fileTagTarget = (doc: Text): TagTarget => {
  const root = orgTreeOf(doc);
  const keywords = root.childrenList.filter(isFileTagsKeyword);
  const tags = keywords.flatMap((node) => node.rawValue.split(':').slice(1).map((s) => s.trim()));
  return {
    placeholder: I18N.EDIT_FILE_TAGS,
    tags: tags.filter(Boolean),
    changes: (selected) => {
      if (!keywords.length) return insertFileTags(root, doc, selected);
      return keywords.map((node, index) => {
        if (!index && selected.length) {
          const insert = buildFileTagsKeyword(selected, node);
          return { from: node.start, to: node.end, insert };
        }
        const line = doc.lineAt(node.start);
        return { from: line.from, to: Math.min(doc.length, line.to + 1) };
      });
    },
  };
};

const headlineTagTarget = (doc: Text, position: number): TagTarget | undefined => {
  let target: TagTarget | undefined;
  walkTree(orgTreeOf(doc), (node) => {
    if (!node.is(NodeType.TagList) || !node.parent?.is(NodeType.Title)) return false;
    if (position < node.start || position > node.end) return false;
    const prefix = doc.sliceString(doc.lineAt(node.start).from, node.start);
    const padding = prefix.length - prefix.trimEnd().length;
    target = {
      placeholder: I18N.EDIT_HEADLINE_TAGS,
      tags: node.rawValue.split(':').filter(Boolean),
      changes: (tags) => ({
        from: tags.length ? node.start : node.start - padding,
        to: node.end,
        insert: tags.length ? formatTags(tags) : '',
      }),
    };
    return true;
  });
  return target;
};

const editTags = async (api: OrgNoteApi, view: EditorView, target: TagTarget) => {
  const original = view.state.doc;
  let current = original;
  let revert = ChangeSet.empty(original.length);
  const isCurrent = () =>
    api.core.useEditor().activeContext?.editorViewGetter() === view && view.state.doc === current;
  const picker = { tags: target.tags, placeholder: target.placeholder, t: i18n.global.t };
  await openTagPicker(api, picker, (tags) => {
    if (!isCurrent() || view.state.readOnly) {
      void api.core.useCompletion().close();
      return;
    }
    const next = ChangeSet.of(target.changes(tags), original.length);
    view.dispatch({
      changes: revert.compose(next),
      annotations: current === original ? isolateHistory.of('before') : undefined,
      userEvent: current === original ? 'input.type.compose.start' : 'input.type.compose',
    });
    current = view.state.doc;
    revert = next.invert(original);
  });
  if (current !== original && isCurrent()) view.dispatch({ annotations: isolateHistory.of('after') });
};

export const insertTag = async (api: OrgNoteApi, headlineTagPosition?: number) => {
  const view = api.core.useEditor().activeContext?.editorViewGetter();
  if (!view || view.state.readOnly) return;
  const target = isPresent(headlineTagPosition)
    ? headlineTagTarget(view.state.doc, headlineTagPosition)
    : fileTagTarget(view.state.doc);
  if (target) await editTags(api, view, target);
};
