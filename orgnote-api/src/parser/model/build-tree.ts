import type { FlatOrgTree } from 'orgnote-parser';
import type { NodeType } from './node-type';
import { OrgNode } from './org-node';
import type { OrgNodeInit } from './org-node';

const SLOTS = ['children', 'title', 'section'] as const;

type NodeExtras = Partial<
  Omit<OrgNodeInit, 'type' | 'value' | 'start' | 'end'>
>;

/**
 * Build the tree from the parser's flat columns in one pass: parents always
 * precede their nodes, so each node is linked as soon as it is created.
 * Frees the flat tree.
 */
export const buildOrgTree = (flat: FlatOrgTree): OrgNode => {
  const { typeNames, types, starts, ends, parents, slots } = flat;
  const values: (string | null)[] = JSON.parse(flat.values);
  const extras: Record<string, NodeExtras> = JSON.parse(flat.extras);
  flat.free();
  const nodes = new Array<OrgNode>(types.length);
  for (let index = 0; index < types.length; index += 1) {
    const node = new OrgNode({
      type: typeNames[types[index]] as NodeType,
      value: values[index] ?? undefined,
      start: starts[index],
      end: ends[index],
      ...extras[index],
    });
    nodes[index] = node;
    if (index > 0) nodes[parents[index]].adopt(node, SLOTS[slots[index]]);
  }
  return nodes[0];
};
