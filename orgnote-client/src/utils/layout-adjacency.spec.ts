import { expect, test } from 'vitest';
import type { LayoutNode, LayoutOrientation } from 'orgnote-api';
import { getAdjacentPaneId, isPaneOnEdge } from './layout-adjacency';

const pane = (paneId: string): LayoutNode => ({
  type: 'pane',
  id: `node-${paneId}`,
  paneId,
});

const split = (
  id: string,
  orientation: LayoutOrientation,
  children: LayoutNode[],
  sizes?: number[],
): LayoutNode => ({
  type: 'split',
  id,
  orientation,
  children,
  sizes,
});

const gridLayout = split('root', 'horizontal', [
  split('left', 'vertical', [pane('top-left'), pane('bottom-left')]),
  split('right', 'vertical', [pane('top-right'), pane('bottom-right')]),
]);

test('getAdjacentPaneId returns the other pane in a horizontal split', () => {
  const layout = split('root', 'horizontal', [pane('left'), pane('right')]);

  expect(getAdjacentPaneId(layout, 'left')).toBe('right');
  expect(getAdjacentPaneId(layout, 'right')).toBe('left');
});

test('getAdjacentPaneId returns the other pane in a vertical split', () => {
  const layout = split('root', 'vertical', [pane('top'), pane('bottom')]);

  expect(getAdjacentPaneId(layout, 'top')).toBe('bottom');
  expect(getAdjacentPaneId(layout, 'bottom')).toBe('top');
});

test('getAdjacentPaneId returns the sibling in the immediate parent split', () => {
  expect(getAdjacentPaneId(gridLayout, 'bottom-right')).toBe('top-right');
  expect(getAdjacentPaneId(gridLayout, 'top-left')).toBe('bottom-left');
});

test('getAdjacentPaneId ignores diagonal panes', () => {
  const diagonalResult = getAdjacentPaneId(gridLayout, 'bottom-right');

  expect(diagonalResult).not.toBe('top-left');
});

test('getAdjacentPaneId works with nested splits', () => {
  const layout = split(
    'root',
    'horizontal',
    [pane('left'), split('right', 'vertical', [pane('top-right'), pane('bottom-right')])],
    [25, 75],
  );

  expect(getAdjacentPaneId(layout, 'bottom-right')).toBe('top-right');
});

test('getAdjacentPaneId returns undefined without another pane', () => {
  expect(getAdjacentPaneId(pane('only'), 'only')).toBeUndefined();
  expect(getAdjacentPaneId(undefined, 'only')).toBeUndefined();
  expect(getAdjacentPaneId(pane('only'), undefined)).toBeUndefined();
});

test('isPaneOnEdge treats every pane of a top/bottom split as right edge', () => {
  const layout = split('root', 'vertical', [pane('top'), pane('bottom')]);

  expect(isPaneOnEdge(layout, 'top', 'right')).toBe(true);
  expect(isPaneOnEdge(layout, 'bottom', 'right')).toBe(true);
});

test('isPaneOnEdge excludes left and middle columns from the right edge', () => {
  const layout = split('root', 'horizontal', [pane('left'), pane('middle'), pane('right')]);

  expect(isPaneOnEdge(layout, 'left', 'right')).toBe(false);
  expect(isPaneOnEdge(layout, 'middle', 'right')).toBe(false);
  expect(isPaneOnEdge(layout, 'right', 'right')).toBe(true);
});

test('isPaneOnEdge treats every pane of a left/right split as bottom edge', () => {
  const layout = split('root', 'horizontal', [pane('left'), pane('right')]);

  expect(isPaneOnEdge(layout, 'left', 'bottom')).toBe(true);
  expect(isPaneOnEdge(layout, 'right', 'bottom')).toBe(true);
});

test('isPaneOnEdge resolves nested grid edges', () => {
  expect(isPaneOnEdge(gridLayout, 'top-right', 'right')).toBe(true);
  expect(isPaneOnEdge(gridLayout, 'bottom-right', 'right')).toBe(true);
  expect(isPaneOnEdge(gridLayout, 'top-left', 'right')).toBe(false);
  expect(isPaneOnEdge(gridLayout, 'bottom-left', 'bottom')).toBe(true);
  expect(isPaneOnEdge(gridLayout, 'top-right', 'bottom')).toBe(false);
});

test('isPaneOnEdge marks only the first row of a three-row split as top edge', () => {
  const layout = split('root', 'vertical', [pane('top'), pane('middle'), pane('bottom')]);

  expect(isPaneOnEdge(layout, 'top', 'top')).toBe(true);
  expect(isPaneOnEdge(layout, 'middle', 'top')).toBe(false);
  expect(isPaneOnEdge(layout, 'bottom', 'top')).toBe(false);
  expect(isPaneOnEdge(gridLayout, 'top-right', 'top')).toBe(true);
});

test('isPaneOnEdge returns false for missing layout or pane', () => {
  expect(isPaneOnEdge(undefined, 'only', 'right')).toBe(false);
  expect(isPaneOnEdge(pane('only'), 'other', 'bottom')).toBe(false);
});
