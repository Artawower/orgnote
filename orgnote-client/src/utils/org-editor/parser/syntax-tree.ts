import type { Parser, PartialParse } from '@lezer/common';
import { NodeSet, NodeType as CmNodeType, Tree } from '@lezer/common';
import type { OrgNode } from 'orgnote-api/parser';
import { NodeType } from 'orgnote-api/parser';
import { orgFoldProps } from './folding';
import { orgIndentProps } from './indent';
import { orgTagsStyles } from './tags';

const MAX_HEADLINE_NAME_LEVEL = 127;
const REUSED_TREE_SIZE_MARKER = -1;
const RECORD_SIZE = 4;

const headlineName = (level: number): string => `Headline-${level}`;

const NODE_NAMES = [
  ...Object.values(NodeType),
  'FileTag',
  'ListBullet',
  'ProgressMark',
  ...Array.from({ length: MAX_HEADLINE_NAME_LEVEL }, (_, index) => headlineName(index + 1)),
];

const NODE_PROPS = [orgTagsStyles, orgFoldProps, orgIndentProps];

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
    return headlineName(Math.min(node.parent.level ?? 1, MAX_HEADLINE_NAME_LEVEL));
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
  if (node.is(NodeType.Operator) && node.parent?.is(NodeType.Progress)) return 'ProgressMark';
  return node.type;
};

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

export const SYNTAX_VISITS_PER_STEP = 32_768;
const NESTED_ADVANCE_COST_IN_VISITS = 16;

interface NestedParse {
  parse: PartialParse;
  node: OrgNode;
}

interface Frame {
  node: OrgNode;
  parts: OrgNode[];
  next: number;
  bufferStart: number;
}

const frameOf = (node: OrgNode, bufferStart: number): Frame => ({
  node,
  parts: parts(node),
  next: 0,
  bufferStart,
});

export class SyntaxTreeBuilder {
  private readonly buffer: number[] = [];
  private readonly reused: Tree[] = [];
  private readonly stack: Frame[];
  private nested?: NestedParse;

  constructor(
    private readonly root: OrgNode,
    private readonly text: string,
    private readonly parsers?: NestedParsers,
  ) {
    this.stack = [frameOf(root, 0)];
  }

  step(maxVisits = SYNTAX_VISITS_PER_STEP): Tree | undefined {
    let visits = 0;
    while (visits < maxVisits && this.stack.length > 0) {
      visits += this.nested ? this.advanceNested(this.nested) : this.visit();
    }
    return this.stack.length > 0 ? undefined : this.build();
  }

  private visit(): number {
    this.visitNext(this.stack[this.stack.length - 1]!);
    return 1;
  }

  private advanceNested({ parse, node }: NestedParse): number {
    const tree = parse.advance();
    if (tree) {
      this.nested = undefined;
      this.reused.push(tree);
      this.buffer.push(this.reused.length - 1, node.start, node.end, REUSED_TREE_SIZE_MARKER);
    }
    return NESTED_ADVANCE_COST_IN_VISITS;
  }

  private visitNext(frame: Frame): void {
    const part = frame.parts[frame.next];
    if (!part) {
      this.stack.pop();
      this.close(frame);
      return;
    }
    frame.next += 1;
    this.open(part);
  }

  private open(node: OrgNode): void {
    const nested = nestedParserFor(node, this.parsers);
    if (!nested) {
      this.stack.push(frameOf(node, this.buffer.length));
      return;
    }
    this.nested = { parse: nested.startParse(this.text.slice(node.start, node.end)), node };
  }

  private close({ node, bufferStart }: Frame): void {
    if (node === this.root) return;
    const id = NODE_IDS.get(nodeName(node)) ?? TEXT_ID;
    const size = this.buffer.length - bufferStart + RECORD_SIZE;
    this.buffer.push(id, node.start, node.end, size);
  }

  private build(): Tree {
    return Tree.build({
      buffer: this.buffer,
      nodeSet: orgNodeSet,
      topID: ROOT_ID,
      length: this.root.end,
      reused: this.reused,
    });
  }
}

export const buildSyntaxTree = (root: OrgNode, text: string, parsers?: NestedParsers): Tree =>
  new SyntaxTreeBuilder(root, text, parsers).step(Number.POSITIVE_INFINITY) as Tree;
