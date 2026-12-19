import { isPresent } from '../../utils/nullable-guards';
import { NodeType } from './node-type';
import type { OrgNode } from './org-node';

const INDENT = '  ';
const ATTRIBUTE_INDENT = '    ';

export interface FormattedLine {
  node: OrgNode;
  isHeader: boolean;
  text: string;
}

const valueSuffix = (node: OrgNode): string =>
  isPresent(node.value) && node.isNot(NodeType.NewLine) ? ` (${JSON.stringify(node.value)})` : '';

const metaValue = (value: unknown): string =>
  typeof value === 'string' ? value : JSON.stringify(value);

const flagAttributes = (node: OrgNode): string[] => [
  ...(isPresent(node.ordered) ? [node.ordered ? 'ordered' : 'unordered'] : []),
  ...(isPresent(node.checked) ? [node.checked ? 'checked' : 'unchecked'] : []),
  ...(isPresent(node.level) ? [`level ${node.level}`] : []),
];

const attributes = (node: OrgNode): string[] => [
  ...flagAttributes(node),
  ...Object.entries(node.properties ?? {}).map(([key, value]) => `${key} ${value}`),
  ...Object.entries(node.meta ?? {}).map(([key, value]) => `${key} ${metaValue(value)}`),
];

const nodeLines = (node: OrgNode, depth: number): FormattedLine[] => {
  const indent = INDENT.repeat(depth);
  return [
    { node, isHeader: true, text: `${indent}${node.type} [${node.start}-${node.end}]${valueSuffix(node)}` },
    ...attributes(node).map((attribute) => ({
      node,
      isHeader: false,
      text: `${indent}${ATTRIBUTE_INDENT}:${attribute}:`,
    })),
  ];
};

const partsOf = (node: OrgNode): OrgNode[] =>
  [node.title, node.section, ...node.children].filter(isPresent);

export const formatOrgTreeLines = (root: OrgNode): FormattedLine[] => {
  const lines: FormattedLine[] = [];
  const pending: [OrgNode, number][] = [[root, 0]];
  while (pending.length > 0) {
    const [node, depth] = pending.pop()!;
    lines.push(...nodeLines(node, depth));
    partsOf(node)
      .reverse()
      .forEach((part) => pending.push([part, depth + 1]));
  }
  return lines;
};

export const formatOrgTree = (root: OrgNode): string =>
  formatOrgTreeLines(root)
    .map(({ text }) => `${text}\n`)
    .join('');
