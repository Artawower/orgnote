import type { LayoutNode, LayoutOrientation, LayoutPaneNode } from 'orgnote-api';

const findFirstPane = (node: LayoutNode): LayoutPaneNode | undefined => {
  if (node.type === 'pane') return node;

  for (const child of node.children) {
    const pane = findFirstPane(child);
    if (pane) return pane;
  }

  return undefined;
};

const findAdjacentPane = (node: LayoutNode, paneId: string): LayoutPaneNode | undefined => {
  if (node.type === 'pane') return undefined;

  const targetIndex = node.children.findIndex(
    (child) => child.type === 'pane' && child.paneId === paneId,
  );

  if (targetIndex !== -1) {
    const sibling = node.children.find((_, index) => index !== targetIndex);
    return sibling ? findFirstPane(sibling) : undefined;
  }

  for (const child of node.children) {
    const adjacentPane = findAdjacentPane(child, paneId);
    if (adjacentPane) return adjacentPane;
  }

  return undefined;
};

export const getAdjacentPaneId = (layout?: LayoutNode, paneId?: string): string | undefined => {
  if (!layout || !paneId) return undefined;
  return findAdjacentPane(layout, paneId)?.paneId;
};

type LayoutEdge = 'top' | 'right' | 'bottom';

const EDGE_SIDE: Record<LayoutEdge, { orientation: LayoutOrientation; first: boolean }> = {
  top: { orientation: 'vertical', first: true },
  right: { orientation: 'horizontal', first: false },
  bottom: { orientation: 'vertical', first: false },
};

export const isPaneOnEdge = (
  node: LayoutNode | undefined,
  paneId: string,
  edge: LayoutEdge,
): boolean => {
  if (!node) return false;
  if (node.type === 'pane') return node.paneId === paneId;
  const { orientation, first } = EDGE_SIDE[edge];
  if (node.orientation === orientation) {
    return isPaneOnEdge(node.children.at(first ? 0 : -1), paneId, edge);
  }
  return node.children.some((child) => isPaneOnEdge(child, paneId, edge));
};
