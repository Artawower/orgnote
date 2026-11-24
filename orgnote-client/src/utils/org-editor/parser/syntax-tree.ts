import type { Parser } from '@lezer/common';
import { NodeSet, NodeType as CmNodeType, Tree } from '@lezer/common';
import type { OrgNode } from 'orgnote-api/parser';
import { NodeType } from 'orgnote-api/parser';
import { orgFoldProps } from './folding';
import { orgIndentProps } from './indent';
import { orgTagsStyles } from './tags';

/**
 * Deeper headline titles share the last name, so the node set stays fixed.
 * Only levels 1–12 are styled (`cmNodes`), so the cap changes no rendering.
 */
const MAX_HEADLINE_LEVEL = 127;
/** A buffer record for a subtree parsed by another language (Lezer `SpecialRecord.Reuse`). */
const REUSED_RECORD = -1;
const RECORD_SIZE = 4;

const headlineName = (level: number): string => `Headline-${level}`;

const NODE_NAMES = [
  ...Object.values(NodeType),
  'FileTag',
  'ListBullet',
  ...Array.from({ length: MAX_HEADLINE_LEVEL }, (_, index) => headlineName(index + 1)),
];

const NODE_PROPS = [orgTagsStyles, orgFoldProps, orgIndentProps];

/** Every editor node type, defined once and shared by all trees. */
export const orgNodeSet = new NodeSet(
  NODE_NAMES.map((name, id) =>
    CmNodeType.define({ id, name, top: name === NodeType.Root, props: NODE_PROPS }),
  ),
);

const NODE_IDS = new Map(NODE_NAMES.map((name, id) => [name, id]));
const ROOT_ID = NODE_NAMES.indexOf(NodeType.Root);
const TEXT_ID = NODE_NAMES.indexOf(NodeType.Text);

const nodeName = (node: OrgNode): string => {
  if (node.is(NodeType.Title) && node.parent?.is(NodeType.Headline)) {
    return headlineName(Math.min(node.parent.level ?? 1, MAX_HEADLINE_LEVEL));
  }
  const isBullet = node.value === '- ' || node.value === '+ ';
  if (
    node.is(NodeType.Operator) &&
    isBullet &&
    node.parent?.parent?.is(NodeType.ListItem) &&
    node.parent.isNot(NodeType.Section)
  ) {
    return 'ListBullet';
  }
  if (node.is(NodeType.Text) && node.parent?.is(NodeType.TagList)) return 'FileTag';
  return node.type;
};

/** Parsers for the languages of source and HTML blocks, by lowercase name. */
export type NestedParsers = Record<string, Parser>;

const nestedParserFor = (node: OrgNode, parsers?: NestedParsers): Parser | undefined => {
  const block = node.parent;
  if (!node.is(NodeType.BlockBody) || !block?.is(NodeType.SrcBlock, NodeType.HtmlBlock)) {
    return undefined;
  }
  const language = block.properties?.language?.toLowerCase();
  const name = language ?? (block.is(NodeType.HtmlBlock) ? 'html' : undefined);
  return name ? parsers?.[name] : undefined;
};

const parts = (node: OrgNode): OrgNode[] =>
  [node.title, node.section, ...node.children].filter((part): part is OrgNode => !!part);

interface BufferBuild {
  buffer: number[];
  reused: Tree[];
  text: string;
  parsers?: NestedParsers;
}

/** Postfix order: a node's record follows its subtree; `size` counts both. */
const appendNode = (build: BufferBuild, node: OrgNode): void => {
  const nested = nestedParserFor(node, build.parsers);
  if (nested) {
    build.reused.push(nested.parse(build.text.slice(node.start, node.end)));
    build.buffer.push(build.reused.length - 1, node.start, node.end, REUSED_RECORD);
    return;
  }
  const subtreeStart = build.buffer.length;
  parts(node).forEach((part) => appendNode(build, part));
  const id = NODE_IDS.get(nodeName(node)) ?? TEXT_ID;
  build.buffer.push(id, node.start, node.end, build.buffer.length - subtreeStart + RECORD_SIZE);
};

/** The editor syntax tree of `root` (a whole or partial parse of `text`). */
export const buildSyntaxTree = (root: OrgNode, text: string, parsers?: NestedParsers): Tree => {
  const build: BufferBuild = { buffer: [], reused: [], text, parsers };
  parts(root).forEach((part) => appendNode(build, part));
  return Tree.build({
    buffer: build.buffer,
    nodeSet: orgNodeSet,
    topID: ROOT_ID,
    length: root.end,
    reused: build.reused,
  });
};
