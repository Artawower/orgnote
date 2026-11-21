import { capture } from "./engines.mjs";
import { createDeepDiff, fingerprint, formatValue } from "./deep-diff.mjs";

const MAX_ADVANCE_CALLS = 100_000;
const deepDiff = createDeepDiff(["expected", "actual"]);

const advanceToEnd = (parser) => {
	for (let calls = 0; calls < MAX_ADVANCE_CALLS; calls++) {
		if (parser.advance()) return;
	}
	throw new Error(`advance() did not finish after ${MAX_ADVANCE_CALLS} calls`);
};

const withoutMeta = ({ meta: _meta, ...tree }) => tree;

const visit = ({ type, start, end, value }) => ({ type, start, end, value: value ?? null });

const expectedTraversal = (node) => [
	visit(node),
	...(node.title ? expectedTraversal(node.title) : []),
	...(node.section ? expectedTraversal(node.section) : []),
	...(node.children ?? []).flatMap(expectedTraversal),
];

const sameVisit = (left, right) => JSON.stringify(left) === JSON.stringify(right);

const checkTraversal = (flat, tree) => {
	const expected = expectedTraversal(tree);
	const actual = flat.map(visit);
	const length = Math.max(expected.length, actual.length);
	const index = Array.from({ length }, (_, i) => i).find((i) => !sameVisit(expected[i], actual[i]));
	if (index === undefined) return [];
	return [
		`walk_tree_flat: visit ${index} expected=${formatValue(expected[index])} actual=${formatValue(actual[index])}; ${actual.length} visits, expected ${expected.length} (actual#${fingerprint(actual)})`,
	];
};

const runSession = (wasm, text) => {
	const parser = new wasm.OrgParser(text);
	try {
		advanceToEnd(parser);
		const metaBeforeFinalize = capture(() => parser.with_meta_info());
		const tree = parser.finalize();
		return { metaBeforeFinalize, tree, flat: parser.walk_tree_flat() };
	} finally {
		parser.free();
	}
};

const checkSession = (session, full, fullWithMeta) => {
	const metaIssues = session.metaBeforeFinalize.ok
		? deepDiff(fullWithMeta.meta ?? {}, session.metaBeforeFinalize.value, "metaBeforeFinalize")
		: [];
	return metaIssues.concat(
		deepDiff(withoutMeta(full), withoutMeta(session.tree), "sessionTree"),
		checkTraversal(session.flat, full),
	);
};

/**
 * Checks the incremental WASM lifecycle against one-shot parsing:
 * metadata before finalize must be complete or rejected, the finalized tree
 * must equal parse(), and walk_tree_flat() must visit title, section and
 * children of every node exactly once, in that order.
 */
export const checkLifecycleContract = (wasm, text) => {
	const result = capture(() =>
		checkSession(runSession(wasm, text), wasm.parse(text), wasm.parse_with_meta(text)),
	);
	const issues = result.ok ? result.value : [`threw: ${result.error}`];
	return issues.map((issue) => `rust contract ${issue}`);
};
