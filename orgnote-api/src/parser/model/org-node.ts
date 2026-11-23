import type { MetaInfo } from 'orgnote-parser';
import { NodeType } from './node-type';

export type NodeMeta = Partial<MetaInfo> & { linkType?: string };

/** The fields a node is created with; positions come from the parser. */
export interface OrgNodeInit {
  type: NodeType;
  value?: string;
  start?: number;
  end?: number;
  level?: number;
  ordered?: boolean;
  checked?: boolean;
  properties?: Record<string, string>;
  meta?: NodeMeta;
}

/**
 * One node of the Org tree. Leaves hold the source text, so the text of any
 * node is its leaves in order (title, section, children). Mutations only mark
 * the tree as changed; `start`/`end` are recomputed from leaf lengths on the
 * next read, so they always describe the current text.
 */
export class OrgNode {
  readonly type: NodeType;
  level?: number;
  ordered?: boolean;
  checked?: boolean;
  properties?: Record<string, string>;
  meta?: NodeMeta;

  private ownValue?: string;
  private ownParent?: OrgNode;
  private ownTitle?: OrgNode;
  private ownSection?: OrgNode;
  private readonly ownChildren: OrgNode[] = [];
  private startOffset: number;
  private endOffset: number;
  private positionsStale = false;

  constructor(init: OrgNodeInit) {
    this.type = init.type;
    this.ownValue = init.value;
    this.startOffset = init.start ?? 0;
    this.endOffset = init.end ?? init.value?.length ?? 0;
    this.level = init.level;
    this.ordered = init.ordered;
    this.checked = init.checked;
    this.properties = init.properties;
    this.meta = init.meta;
  }

  get value(): string | undefined {
    return this.ownValue;
  }

  /** Changing the text marks the positions of the tree as stale. */
  set value(value: string | undefined) {
    this.ownValue = value;
    this.markChanged();
  }

  get parent(): OrgNode | undefined {
    return this.ownParent;
  }

  get title(): OrgNode | undefined {
    return this.ownTitle;
  }

  get section(): OrgNode | undefined {
    return this.ownSection;
  }

  get children(): readonly OrgNode[] {
    return this.ownChildren;
  }

  /** A snapshot of the children, safe to iterate while mutating. */
  get childrenList(): OrgNode[] {
    return this.ownChildren.slice();
  }

  get start(): number {
    this.refreshPositions();
    return this.startOffset;
  }

  get end(): number {
    this.refreshPositions();
    return this.endOffset;
  }

  get length(): number {
    return this.end - this.start;
  }

  get prev(): OrgNode | undefined {
    return this.sibling(-1);
  }

  get next(): OrgNode | undefined {
    return this.sibling(1);
  }

  /** The source text of the node and everything inside it. */
  get rawValue(): string {
    const parts = this.parts();
    if (parts.length === 0) return this.value ?? '';
    return parts.map((part) => part.rawValue).join('');
  }

  /** The text without markup operators and line breaks between parts. */
  get cleanValue(): string {
    if (this.value) return this.value;
    return this.parts()
      .filter((part) => part.isNot(NodeType.Operator, NodeType.NewLine))
      .map((part) => part.cleanValue)
      .join('');
  }

  is(...types: NodeType[]): boolean {
    return types.includes(this.type);
  }

  isNot(...types: NodeType[]): boolean {
    return !this.is(...types);
  }

  setValue(value: string): void {
    this.value = value;
  }

  /** Append a detached node as the last child. */
  addChild(child: OrgNode): OrgNode {
    if (child.ownParent)
      throw new Error('OrgNode.addChild: node already has a parent');
    if (child === this || this.hasAncestor(child)) {
      throw new Error('OrgNode.addChild: a node cannot contain itself');
    }
    child.ownParent = this;
    this.ownChildren.push(child);
    this.markChanged();
    return child;
  }

  /** Detach a child, title or section; its subtree keeps its text and starts at offset 0. */
  removeNode(child: OrgNode): void {
    if (!this.unlink(child)) return;
    child.ownParent = undefined;
    child.positionsStale = true;
    this.markChanged();
  }

  /** Remove the node from its parent, if any. */
  detach(): void {
    this.ownParent?.removeNode(this);
  }

  /** Change a headline level by rewriting its stars. */
  setLevel(level: number): void {
    const stars = this.ownTitle?.ownChildren.find((node) =>
      node.is(NodeType.Operator)
    );
    if (!stars) throw new Error('OrgNode.setLevel: headline has no stars');
    stars.setValue(`${'*'.repeat(level)} `);
    this.level = level;
  }

  /** @internal Link a node built by the tree builder, without marking a change. */
  adopt(node: OrgNode, slot: 'children' | 'title' | 'section'): void {
    node.ownParent = this;
    if (slot === 'children') this.ownChildren.push(node);
    else if (slot === 'title') this.ownTitle = node;
    else this.ownSection = node;
  }

  /** Title, section, then children: the order of the node's text. */
  private parts(): OrgNode[] {
    const linked = [this.ownTitle, this.ownSection].filter(
      (node): node is OrgNode => !!node
    );
    return linked.concat(this.ownChildren);
  }

  private sibling(step: number): OrgNode | undefined {
    const siblings = this.ownParent?.ownChildren;
    const index = siblings?.indexOf(this) ?? -1;
    return index < 0 ? undefined : siblings?.[index + step];
  }

  /** Drop `child` from the title, section or children slot it occupies. */
  private unlink(child: OrgNode): boolean {
    if (child === this.ownTitle) this.ownTitle = undefined;
    else if (child === this.ownSection) this.ownSection = undefined;
    else if (this.ownChildren.includes(child))
      this.ownChildren.splice(this.ownChildren.indexOf(child), 1);
    else return false;
    return true;
  }

  private top(): OrgNode {
    return this.ownParent ? this.ownParent.top() : this;
  }

  private hasAncestor(node: OrgNode): boolean {
    for (let current = this.ownParent; current; current = current.ownParent) {
      if (current === node) return true;
    }
    return false;
  }

  private markChanged(): void {
    this.top().positionsStale = true;
  }

  private refreshPositions(): void {
    const top = this.top();
    if (!top.positionsStale) return;
    top.positionsStale = false;
    top.assignPositions(0);
  }

  private assignPositions(offset: number): number {
    this.startOffset = offset;
    const parts = this.parts();
    const end =
      parts.length === 0
        ? offset + (this.value?.length ?? 0)
        : parts.reduce(
            (position, part) => part.assignPositions(position),
            offset
          );
    this.endOffset = end;
    return end;
  }
}
