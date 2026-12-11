import type { FlatOrgTree } from 'orgnote-parser';
import type { NodeType } from './node-type';
import { OrgNode } from './org-node';
import type { NodeMeta, OrgNodeInit } from './org-node';

const SLOTS = ['children', 'title', 'section'] as const;

export const ORG_NODES_PER_STEP = 16_384;
export const ORG_HEADINGS_PER_STEP = 1_024;

type NodeExtras = Partial<Omit<OrgNodeInit, 'type' | 'value' | 'start' | 'end'>>;

const NO_VALUE = -1;

interface FlatColumns {
  typeNames: string[];
  types: Uint8Array;
  starts: Uint32Array;
  ends: Uint32Array;
  parents: Int32Array;
  slots: Uint8Array;
  values: TextColumn;
  extras: TextColumn;
  headings: TextColumn;
  metaJson?: string;
}

class TextColumn {
  private start = 0;

  constructor(
    private readonly text: string,
    private readonly ends: Int32Array,
  ) {}

  get length(): number {
    return this.ends.length;
  }

  next(index: number): string | undefined {
    const end = this.ends[index];
    if (end === NO_VALUE) return undefined;
    const item = this.text.slice(this.start, end);
    this.start = end;
    return item;
  }
}

const readColumns = (flat: FlatOrgTree): FlatColumns => ({
  typeNames: flat.typeNames,
  types: flat.types,
  starts: flat.starts,
  ends: flat.ends,
  parents: flat.parents,
  slots: flat.slots,
  values: new TextColumn(flat.valueText, flat.valueEnds),
  extras: new TextColumn(flat.extrasText, flat.extrasEnds),
  headings: new TextColumn(flat.headingsText, flat.headingEnds),
  metaJson: flat.metaJson,
});

const parseExtras = (json: string | undefined): NodeExtras | undefined =>
  json === undefined ? undefined : JSON.parse(json);

export class OrgTreeBuilder {
  private readonly columns: FlatColumns;
  private readonly nodes: OrgNode[];
  private readonly headings: unknown[] = [];
  private nextNode = 0;
  private root?: OrgNode;

  constructor(flat: FlatOrgTree) {
    this.columns = readColumns(flat);
    flat.free();
    this.nodes = new Array<OrgNode>(this.columns.types.length);
  }

  step(maxNodes = ORG_NODES_PER_STEP, maxHeadings = ORG_HEADINGS_PER_STEP): OrgNode | undefined {
    if (this.root) return this.root;
    if (!this.buildNodes(maxNodes) || !this.parseHeadings(maxHeadings)) return undefined;
    this.root = this.withRootMeta(this.nodes[0]);
    return this.root;
  }

  private buildNodes(maxNodes: number): boolean {
    const end = Math.min(this.nodes.length, this.nextNode + maxNodes);
    for (; this.nextNode < end; this.nextNode += 1) this.buildNode(this.nextNode);
    return this.nextNode === this.nodes.length;
  }

  private parseHeadings(maxHeadings: number): boolean {
    const { headings } = this.columns;
    const end = Math.min(headings.length, this.headings.length + maxHeadings);
    for (let index = this.headings.length; index < end; index += 1) {
      this.headings.push(JSON.parse(headings.next(index) as string));
    }
    return this.headings.length === headings.length;
  }

  private withRootMeta(root: OrgNode): OrgNode {
    const { metaJson } = this.columns;
    if (metaJson === undefined) return root;
    const meta: NodeMeta = JSON.parse(metaJson);
    if (Array.isArray(meta.headings)) meta.headings = this.headings as NodeMeta['headings'];
    root.meta = meta;
    return root;
  }

  private buildNode(index: number): void {
    const { typeNames, types, starts, ends, parents, slots, values, extras } = this.columns;
    const node = new OrgNode({
      type: typeNames[types[index]] as NodeType,
      value: values.next(index),
      start: starts[index],
      end: ends[index],
      ...parseExtras(extras.next(index)),
    });
    this.nodes[index] = node;
    if (index > 0) this.nodes[parents[index]].adopt(node, SLOTS[slots[index]]);
  }
}

export const buildOrgTree = (flat: FlatOrgTree): OrgNode =>
  new OrgTreeBuilder(flat).step(Number.POSITIVE_INFINITY, Number.POSITIVE_INFINITY) as OrgNode;
