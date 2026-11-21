import { checkLifecycleContract } from "./contract.mjs";
import { createDeepDiff } from "./deep-diff.mjs";
import { capture } from "./engines.mjs";
import { checkRustExpectations, withoutOverriddenPaths } from "./expectations.mjs";
import { checkSourceFidelity } from "./fidelity.mjs";
import { normalizeNode } from "./normalize.mjs";
import { applyApprovedTsRules } from "./ts-rules.mjs";
import { diffNode } from "./tree-diff.mjs";

const deepDiff = createDeepDiff(["ts", "rust"]);

const compareTrees = (ts, rust) => {
	if (!ts.ok || !rust.ok) return [];
	const tsDecided = applyApprovedTsRules(ts.value);
	return diffNode(normalizeNode(tsDecided, "ts"), normalizeNode(rust.value, "rust"));
};

const thrown = (side, result) => (result.ok ? [] : [`${side} threw: ${result.error}`]);

const runTreeCase = ({ ts, rust }, { text, expectRust }) => {
	const tsTree = capture(() => ts.parseTree(text));
	const rustTree = capture(() => rust.parseTree(text));
	if (!rustTree.ok) return thrown("ts", tsTree).concat(thrown("rust", rustTree));
	return thrown("ts", tsTree).concat(
		withoutOverriddenPaths(compareTrees(tsTree, rustTree), expectRust),
		checkSourceFidelity(rustTree.value, text),
		checkRustExpectations(rustTree.value, expectRust),
		checkLifecycleContract(rust.wasm, text),
	);
};

const runTimestampCase = ({ ts, rust }, { text }) => {
	const tsDate = capture(() => ts.parseTimestamp(text));
	const rustDate = capture(() => rust.parseTimestamp(text));
	const both = tsDate.ok && rustDate.ok ? deepDiff(tsDate.value, rustDate.value, "timestamp") : [];
	return thrown("ts", tsDate).concat(thrown("rust", rustDate), both);
};

const RUNNERS = { tree: runTreeCase, timestamp: runTimestampCase };

/** Returns every difference and contract violation found for one corpus case. */
export const runCase = (engines, testCase) => {
	const runner = RUNNERS[testCase.kind ?? "tree"];
	if (!runner) return [`corpus: unknown case kind ${JSON.stringify(testCase.kind)}`];
	return runner(engines, testCase);
};
