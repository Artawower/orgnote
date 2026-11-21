import type { OrgNode } from './org-node';

/**
 * Visit nodes in text order: a node, its title, section, then children. A
 * callback returning `true` skips the node's subtree.
 */
export const walkTree = (
  root: OrgNode,
  callback: (node: OrgNode) => boolean | void
): void => {
  const pending = [root];
  while (pending.length > 0) {
    const node = pending.pop()!;
    if (callback(node)) continue;
    const parts = [node.title, node.section, ...node.children].filter(
      (part): part is OrgNode => !!part
    );
    for (let index = parts.length - 1; index >= 0; index -= 1)
      pending.push(parts[index]);
  }
};

/** The first later sibling matching `predicate`, unless `stop` matches first. */
export const findNextSibling = (
  node: OrgNode,
  predicate: (sibling: OrgNode) => boolean,
  stop?: (sibling: OrgNode) => boolean
): OrgNode | undefined => {
  for (let sibling = node.next; sibling; sibling = sibling.next) {
    if (predicate(sibling)) return sibling;
    if (stop?.(sibling)) return undefined;
  }
  return undefined;
};
