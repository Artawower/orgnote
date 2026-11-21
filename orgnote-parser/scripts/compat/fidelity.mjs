import { formatValue } from "./deep-diff.mjs";

const nestedNodes = (node) =>
	[
		...(node.title ? [["title", node.title]] : []),
		...(node.section ? [["section", node.section]] : []),
		...(node.children ?? []).map((child, index) => [`children[${index}]`, child]),
	].sort(([, a], [, b]) => a.start - b.start);

const checkLeaf = (node, text, path) => {
	const source = text.slice(node.start, node.end);
	if ((node.value ?? "") === source) return [];
	return [`${path}: leaf value ${formatValue(node.value)} != source ${formatValue(source)}`];
};

const describeGap = ([end, start]) =>
	start > end ? `source ${end}-${start} is not covered` : `ranges overlap at ${start}-${end}`;

const coverageGaps = (node, nested, path) => {
	const bounds = [node.start, ...nested.flatMap(([, child]) => [child.start, child.end]), node.end];
	const pairs = Array.from({ length: bounds.length / 2 }, (_, index) => [
		bounds[index * 2],
		bounds[index * 2 + 1],
	]);
	return pairs
		.filter(([end, start]) => end !== start)
		.map((pair) => `${path}: ${describeGap(pair)}`);
};

const checkNode = (node, text, path) => {
	const nested = nestedNodes(node);
	if (nested.length === 0) return checkLeaf(node, text, path);
	return coverageGaps(node, nested, path).concat(
		nested.flatMap(([key, child]) => checkNode(child, text, `${path}.${key}`)),
	);
};

/**
 * Verifies that leaves tile the source exactly, so the document can be
 * rebuilt from the tree without loss.
 */
export const checkSourceFidelity = (tree, text) => {
	const rootRange =
		tree.start === 0 && tree.end === text.length
			? []
			: [`root: range ${tree.start}-${tree.end} != source 0-${text.length}`];
	return rootRange.concat(checkNode(tree, text, "root")).map((issue) => `rust fidelity ${issue}`);
};
