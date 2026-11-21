import { createHash } from "node:crypto";

const MAX_VALUE_LENGTH = 80;
const FINGERPRINT_LENGTH = 12;

const isObject = (value) =>
	typeof value === "object" && value !== null && !Array.isArray(value);

/** Short content hash, so ledger entries stay exact without storing whole subtrees. */
export const fingerprint = (value) =>
	createHash("sha256")
		.update(JSON.stringify(value) ?? "undefined")
		.digest("hex")
		.slice(0, FINGERPRINT_LENGTH);

/** Formats a value for a difference entry; long values keep a hash of their full content. */
export const formatValue = (value) => {
	const json = JSON.stringify(value) ?? "undefined";
	if (json.length <= MAX_VALUE_LENGTH) return json;
	return `${json.slice(0, MAX_VALUE_LENGTH)}…(${json.length} chars, sha256:${fingerprint(value)})`;
};

/**
 * Creates a function listing every leaf-level difference between two
 * JSON-like values; `labels` name the two sides in the report.
 */
export const createDeepDiff = ([leftLabel, rightLabel]) => {
	const mismatch = (path, left, right) =>
		`${path}: ${leftLabel}=${formatValue(left)} ${rightLabel}=${formatValue(right)}`;

	const diffArrays = (left, right, path) => {
		const lengthDiff =
			left.length === right.length
				? []
				: [mismatch(`${path}.length`, left.length, right.length)];
		const shared = Array.from({ length: Math.min(left.length, right.length) });
		return lengthDiff.concat(
			shared.flatMap((_, index) => deepDiff(left[index], right[index], `${path}[${index}]`)),
		);
	};

	const diffObjects = (left, right, path) => {
		const keys = [...new Set([...Object.keys(left), ...Object.keys(right)])].sort();
		return keys.flatMap((key) => deepDiff(left[key], right[key], `${path}.${key}`));
	};

	const deepDiff = (left, right, path) => {
		if (Array.isArray(left) && Array.isArray(right)) return diffArrays(left, right, path);
		if (isObject(left) && isObject(right)) return diffObjects(left, right, path);
		return Object.is(left, right) ? [] : [mismatch(path, left, right)];
	};

	return deepDiff;
};
