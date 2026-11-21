import { createDeepDiff, fingerprint, formatValue } from "./deep-diff.mjs";

const deepDiff = createDeepDiff(["ts", "rust"]);

const diffFields = (ts, rust, path) =>
	deepDiff(ts.value, rust.value, `${path}.value`).concat(
		deepDiff(ts.properties, rust.properties, `${path}.properties`),
		deepDiff(ts.meta, rust.meta, `${path}.meta`),
	);

const describe = (node) =>
	node ? `${node.type}[${node.start}-${node.end}] ${formatValue(node.value ?? "")}` : "missing";

const sameShape = (ts, rust) =>
	Boolean(ts && rust) &&
	ts.type === rust.type &&
	ts.start === rust.start &&
	ts.end === rust.end;

const diffNested = (ts, rust, path, key) =>
	ts?.[key] || rust?.[key] ? diffNode(ts?.[key], rust?.[key], `${path}.${key}`) : [];

const diffChildren = (ts = [], rust = [], path) => {
	const length = Math.max(ts.length, rust.length);
	const indexes = Array.from({ length }, (_, index) => index);
	const firstMismatch = indexes.find((index) => !sameShape(ts[index], rust[index]));
	const aligned = indexes.slice(0, firstMismatch ?? length);
	const nested = aligned.flatMap((index) =>
		diffNode(ts[index], rust[index], `${path}.children[${index}]`),
	);
	if (firstMismatch === undefined) return nested;
	const at = `${path}.children[${firstMismatch}]`;
	const rest = (list) => fingerprint(list.slice(firstMismatch));
	return nested.concat(
		`${at}: ts=${describe(ts[firstMismatch])} rust=${describe(rust[firstMismatch])} (siblings from here: ts#${rest(ts)} rust#${rest(rust)})`,
	);
};

/**
 * Compares normalized trees. Siblings are aligned by index; the first
 * structural mismatch in a children list is reported once, with fingerprints
 * of the unaligned remainder so any later change still alters the entry.
 */
export const diffNode = (ts, rust, path = "root") => {
	if (!sameShape(ts, rust))
		return [`${path}: ts=${describe(ts)} rust=${describe(rust)} (subtrees: ts#${fingerprint(ts)} rust#${fingerprint(rust)})`];
	return diffFields(ts, rust, path).concat(
		diffNested(ts, rust, path, "title"),
		diffNested(ts, rust, path, "section"),
		diffChildren(ts.children, rust.children, path),
	);
};
