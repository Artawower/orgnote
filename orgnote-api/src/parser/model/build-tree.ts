import type { FlatOrgTree } from 'orgnote-parser';
import type { NodeType } from './node-type';
import { OrgNode } from './org-node';
import type { OrgNodeInit } from './org-node';

const SLOTS = ['children', 'title', 'section'] as const;

/** Nodes built per {@link OrgTreeBuilder.step}: a few milliseconds of work. */
export const ORG_NODES_PER_STEP = 16_384;

type NodeExtras = Partial<
  Omit<OrgNodeInit, 'type' | 'value' | 'start' | 'end'>
>;

interface FlatColumns {
  typeNames: string[];
  types: Uint8Array;
  starts: Uint32Array;
  ends: Uint32Array;
  parents: Int32Array;
  slots: Uint8Array;
  valueText: string;
  /** Per node, the end of its value in `valueText`, or -1. */
  valueEnds: Int32Array;
  extras: Record<string, NodeExtras>;
}

const NO_VALUE = -1;

const readColumns = (flat: FlatOrgTree): FlatColumns => {
  const { typeNames, types, starts, ends, parents, slots } = flat;
  const { valueText, valueEnds } = flat;
  const extras: Record<string, NodeExtras> = JSON.parse(flat.extras);
  return { typeNames, types, starts, ends, parents, slots, valueText, valueEnds, extras };
};

/**
 * Builds the tree from the parser's flat columns in steps, so a caller can
 * yield between them: parents always precede their nodes, so each node is
 * linked as soon as it is created. Reads and frees the flat tree at once.
 */
export class OrgTreeBuilder {
  private readonly columns: FlatColumns;
  private readonly nodes: OrgNode[];
  private next = 0;
  /** Values follow each other in `valueText`: where the next one starts. */
  private valueStart = 0;

  constructor(flat: FlatOrgTree) {
    this.columns = readColumns(flat);
    flat.free();
    this.nodes = new Array<OrgNode>(this.columns.types.length);
  }

  /** Build up to `maxNodes` more nodes; the root once every node is built. */
  step(maxNodes = ORG_NODES_PER_STEP): OrgNode | undefined {
    const end = Math.min(this.nodes.length, this.next + maxNodes);
    for (; this.next < end; this.next += 1) this.buildNode(this.next);
    return this.next === this.nodes.length ? this.nodes[0] : undefined;
  }

  private buildNode(index: number): void {
    const { typeNames, types, starts, ends, extras, parents, slots } =
      this.columns;
    const node = new OrgNode({
      type: typeNames[types[index]] as NodeType,
      value: this.valueOf(index),
      start: starts[index],
      end: ends[index],
      ...extras[index],
    });
    this.nodes[index] = node;
    if (index > 0) this.nodes[parents[index]].adopt(node, SLOTS[slots[index]]);
  }

  /** Nodes are built in order, so each value starts where the last ended. */
  private valueOf(index: number): string | undefined {
    const end = this.columns.valueEnds[index];
    if (end === NO_VALUE) return undefined;
    const value = this.columns.valueText.slice(this.valueStart, end);
    this.valueStart = end;
    return value;
  }
}

/** Build the whole tree from the parser's flat columns. Frees the flat tree. */
export const buildOrgTree = (flat: FlatOrgTree): OrgNode =>
  new OrgTreeBuilder(flat).step(Number.POSITIVE_INFINITY) as OrgNode;
