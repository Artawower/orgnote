/**
 * Approved decisions applied to the TS tree before comparison (see
 * tests/compat/README.md, "Difference decisions"): the TS output is turned
 * into what the decision expects, so Rust is still compared, not skipped.
 */
const TITLE_SKIPPED = new Set(["operator", "newLine", "indent", "todoKeyword", "priority", "tagList", "progress"]);
const PROPERTY_OWNERS = new Set(["root", "headline"]);

const nestedNodes = (node) => [node.title, node.section, ...(node.children ?? [])].filter(Boolean);

const collectHeadlines = (node, out = []) => {
	if (node.type === "headline") out.push(node);
	nestedNodes(node).forEach((child) => collectHeadlines(child, out));
	return out;
};

const SOURCE_KEPT = new Set(["subscript", "superscript"]);

const rawValue = (node) => {
	const nested = nestedNodes(node);
	return nested.length === 0 ? (node.value ?? "") : nested.map(rawValue).join("");
};

/** Clean title rule: title text without markers, keyword, priority, tags;
 * sub/superscripts keep their source and every other leaf (text, raw link,
 * entity, …) keeps its value. */
const cleanTitle = (node) => {
	if (TITLE_SKIPPED.has(node.type)) return "";
	if (SOURCE_KEPT.has(node.type)) return rawValue(node);
	const nested = nestedNodes(node);
	if (nested.length === 0) return node.value ?? "";
	return nested.map(cleanTitle).join("");
};

const withCleanTitles = (meta, headlines) => {
	if (!meta?.headings) return meta;
	const byStart = new Map(headlines.map((headline) => [headline.start, headline]));
	const headings = meta.headings.map((heading) => {
		const headline = byStart.get(heading.start);
		return headline?.title ? { ...heading, title: cleanTitle(headline.title).trim() } : heading;
	});
	return { ...meta, headings };
};

const trimEntries = (record) =>
	Object.fromEntries(
		Object.entries(record).map(([key, value]) => [key.trim(), typeof value === "string" ? value.trim() : value]),
	);

const withTrimmedProperties = (node) =>
	PROPERTY_OWNERS.has(node.type) && node.properties ? { ...node, properties: trimEntries(node.properties) } : node;

const applyToNodes = (node) => {
	const next = withTrimmedProperties(node);
	return {
		...next,
		...(next.title && { title: applyToNodes(next.title) }),
		...(next.section && { section: applyToNodes(next.section) }),
		...(next.children && { children: next.children.map(applyToNodes) }),
	};
};

/** TS tree with the approved title, property and metadata decisions applied. */
export const applyApprovedTsRules = (tree) => {
	const nodes = applyToNodes(tree);
	const meta = withCleanTitles(tree.meta, collectHeadlines(tree));
	return meta ? { ...nodes, meta: trimEntries(meta) } : nodes;
};
