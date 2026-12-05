import { walkTree, NodeType, type OrgNode } from 'org-mode-ast';
import { isPresent } from 'orgnote-api/utils';

const NON_TITLE_TEXT_NODES = [
  NodeType.Operator,
  NodeType.TodoKeyword,
  NodeType.Priority,
  NodeType.TagList,
  NodeType.NewLine,
];

const normalizeWhitespace = (text: string): string => text.replace(/\s+/g, ' ').trim();

const getTitleTextNodes = (headline: OrgNode): OrgNode[] =>
  headline.title?.children?.asArray().filter((child) => child.isNot(...NON_TITLE_TEXT_NODES)) ??
  [];

const findLinkLabel = (link: OrgNode): OrgNode | undefined => {
  const parts = link.children?.asArray() ?? [];
  return parts.find((part) => part.is(NodeType.LinkName)) ?? parts.find((part) => part.is(NodeType.LinkUrl));
};

const toDisplayText =
  (textKey: 'rawValue' | 'cleanValue') =>
  (node: OrgNode): string => {
    if (node.isNot(NodeType.Link)) return node[textKey];
    return findLinkLabel(node)?.cleanValue ?? '';
  };

const getHeadlineTexts = (headline: OrgNode): string[] => {
  const nodes = getTitleTextNodes(headline);
  const rawText = nodes.map(toDisplayText('rawValue')).join('');
  const cleanText = nodes.map(toDisplayText('cleanValue')).join('');
  return [normalizeWhitespace(rawText), normalizeWhitespace(cleanText)];
};

/**
 * Finds the start position of the first headline whose text, without TODO keyword,
 * priority and tags, matches the given title. Links count as their description (or URL),
 * as Org displays them. Both the raw text (with markup, as Org compares it) and the clean
 * text are accepted.
 */
export const findHeadlinePosition = (root: OrgNode, title: string): number | undefined => {
  const normalizedTitle = normalizeWhitespace(title);
  if (!normalizedTitle) return;

  let position: number | undefined;
  walkTree(root, (node) => {
    if (isPresent(position)) return true;
    if (node.isNot(NodeType.Headline)) return false;
    if (!getHeadlineTexts(node).includes(normalizedTitle)) return false;
    position = node.start;
    return true;
  });
  return position;
};
