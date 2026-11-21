import { createDeepDiff } from "./deep-diff.mjs";

const deepDiff = createDeepDiff(["expected", "actual"]);
const PATH_SEGMENT = /[^.[\]]+/g;

const readPath = (tree, path) =>
	path
		.match(PATH_SEGMENT)
		.slice(1)
		.reduce((node, segment) => node?.[segment], tree);

/**
 * Checks explicit expected values on the raw Rust tree. Used where the TS
 * baseline cannot serve as the oracle, such as Paragraph boundaries or TS
 * bugs. `null` expects the field to be absent.
 */
export const checkRustExpectations = (tree, expectations = {}) =>
	Object.entries(expectations).flatMap(([path, expected]) =>
		deepDiff(expected ?? undefined, readPath(tree, path), path).map(
			(issue) => `rust expect ${issue}`,
		),
	);

const isWithin = (diffPath, expectedPath) =>
	diffPath === expectedPath ||
	diffPath.startsWith(`${expectedPath}.`) ||
	diffPath.startsWith(`${expectedPath}[`);

const STRUCTURAL_RECORD = /\((subtrees|siblings from here):/;

/**
 * Drops TS comparison differences of fields (value, properties, meta) at or
 * below a path that has an explicit Rust expectation: there the expectation,
 * not the TS baseline, is the oracle. Structural mismatch records are never
 * dropped, because their fingerprints also guard the following siblings.
 * Paths match literally, so this applies where the normalized and raw trees
 * share a path (document metadata, nodes outside Paragraph wrappers).
 */
export const withoutOverriddenPaths = (differences, expectations = {}) => {
	const paths = Object.keys(expectations);
	return differences.filter((difference) => {
		if (STRUCTURAL_RECORD.test(difference)) return true;
		const diffPath = difference.slice(0, difference.indexOf(": "));
		return !paths.some((path) => isWithin(diffPath, path));
	});
};
