/**
 * Approved representation differences. Everything not listed here is compared.
 * Keep this list in sync with tests/compat/README.md.
 */
const RUST_ONLY_FIELDS = new Set(["level", "ordered", "checked"]);
const WRAPPER_TYPES = new Set(["paragraph"]);
const NODE_FIELDS = ["value", "properties", "meta"];
const RUST_ADDITIVE_PROPERTY_KEYS = {
	property: new Set(["key", "value"]),
	propertyDrawer: new Set(["name"]),
	drawer: new Set(["name"]),
};

const isEmpty = (value) =>
	value === undefined ||
	value === "" ||
	(typeof value === "object" && value !== null && Object.keys(value).length === 0);

const withoutAdditiveProperties = (node, engine) => {
	const additive = engine === "rust" ? RUST_ADDITIVE_PROPERTY_KEYS[node.type] : undefined;
	if (!additive || !node.properties) return node;
	const properties = Object.fromEntries(
		Object.entries(node.properties).filter(([key]) => !additive.has(key)),
	);
	return { ...node, properties };
};

const pickFields = (node, engine) =>
	Object.fromEntries(
		Object.entries(node).filter(
			([key, value]) =>
				NODE_FIELDS.includes(key) &&
				!isEmpty(value) &&
				!(engine === "rust" && RUST_ONLY_FIELDS.has(key)),
		),
	);

const normalizeChildren = (children, engine) =>
	(children ?? []).flatMap((child) =>
		engine === "rust" && WRAPPER_TYPES.has(child.type)
			? normalizeChildren(child.children, engine)
			: [normalizeNode(child, engine)],
	);

const withNested = (node, source, engine) => {
	const children = normalizeChildren(source.children, engine);
	if (children.length > 0) node.children = children;
	if (source.title) node.title = normalizeNode(source.title, engine);
	if (source.section) node.section = normalizeNode(source.section, engine);
	return node;
};

/** Converts an engine's JSON tree into the shared comparable shape. */
export const normalizeNode = (node, engine) =>
	withNested(
		{
			type: node.type,
			start: node.start,
			end: node.end,
			...pickFields(withoutAdditiveProperties(node, engine), engine),
		},
		node,
		engine,
	);
