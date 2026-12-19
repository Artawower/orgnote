import { computed, type ComputedRef, type Ref } from 'vue';
import { formatOrgTreeLines, walkTree, type FormattedLine, type OrgNode } from 'orgnote-api/parser';
import { escapeHtml } from 'src/utils/escape-html';

interface EscapedLine extends FormattedLine {
  html: string;
}

const RANGE = /\[\d+-\d+\]/;

const findNodeAtCursor = (root: OrgNode, position: number): OrgNode | undefined => {
  let found: OrgNode | undefined;
  walkTree(root, (node) => {
    if (node.start <= position && node.end >= position) found = node;
    return false;
  });
  return found;
};

const highlightRange = (html: string): string =>
  html.replace(RANGE, (range) => `<span class="highlighted-range">${range}</span>`);

export const useAstDump = (
  orgNode: Ref<OrgNode | undefined>,
  cursorPosition: Ref<number>,
): ComputedRef<string> => {
  const lines = computed((): EscapedLine[] =>
    orgNode.value
      ? formatOrgTreeLines(orgNode.value).map((line) => ({ ...line, html: escapeHtml(line.text) }))
      : [],
  );
  const selected = computed(() =>
    orgNode.value ? findNodeAtCursor(orgNode.value, cursorPosition.value) : undefined,
  );
  return computed(() =>
    lines.value
      .map((line) => (line.isHeader && line.node === selected.value ? highlightRange(line.html) : line.html))
      .join('\n'),
  );
};
