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

/** Visit the ancestors of `node`, nearest first, until `callback` returns `true`. */
export const walkThroughParents = (
  node: OrgNode,
  callback: (parent: OrgNode) => boolean | void
): void => {
  for (let parent = node.parent; parent; parent = parent.parent) {
    if (callback(parent)) return;
  }
};

/**
 * The nearest ancestor matching `predicate`. A predicate may return
 * `[found, stop]` to end the search early without a match.
 */
export const findParent = (
  node: OrgNode,
  predicate: (parent: OrgNode) => boolean | [boolean, boolean]
): OrgNode | undefined => {
  let found: OrgNode | undefined;
  walkThroughParents(node, (parent) => {
    const result = predicate(parent);
    const [isFound, isFinished] = Array.isArray(result)
      ? result
      : [result, false];
    if (isFound) found = parent;
    return isFound || isFinished;
  });
  return found;
};
