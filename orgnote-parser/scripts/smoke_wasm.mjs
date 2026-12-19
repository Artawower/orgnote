import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";

const loadModule = createRequire(import.meta.url);
const parser = loadModule("../pkg/orgnote_parser.js");

const expect = (condition, message) => {
	if (!condition) throw new TypeError(message);
};

const verifyFullParse = () => {
	const text = "🙂 text\n";
	const tree = parser.parse_with_meta(text);
	expect(!(tree instanceof Map), "AST must be a plain object");
	expect(tree.end === text.length, "AST ranges must use UTF-16 code units");
};

const advanceUntilStopped = (incremental, remaining = 10_000) => {
	expect(remaining > 0, "Parser did not stop");
	if (incremental.advance()) return;
	advanceUntilStopped(incremental, remaining - 1);
};

const verifyPartialParse = () => {
	const incremental = new parser.OrgParser("🙂 first\nsecond\n");
	incremental.stop_at(3);
	advanceUntilStopped(incremental);
	expect(!incremental.is_done(), "Partial parse must not report complete");
	expect(
		incremental.parsed_pos() >= 3,
		"Partial parse must reach its stop position",
	);
	expect(
		!(incremental.finalize() instanceof Map),
		"Partial AST must be a plain object",
	);
};

const verifyMetaPositions = () => {
	const incremental = new parser.OrgParser("🙂\n* Task\n");
	advanceUntilStopped(incremental);
	const meta = incremental.with_meta_info();
	expect(
		meta.headings[0].start === 3,
		"Metadata ranges must use UTF-16 code units",
	);
};

const verifyDiff = () => {
	const text = "🙂 changed";
	const diff = parser.get_diff(text, "🙂 original");
	expect(Array.isArray(diff), "Diff must be a plain array");
	expect(
		diff.every((entry) => entry.end <= text.length),
		"Diff ranges must use UTF-16 code units",
	);
};

const verifyConfig = () => {
	const config = {
		todoKeywords: ["NEXT"],
		imgExtensions: ["png"],
		httpLinkRegexp: "ignored: removed option",
	};
	const tree = parser.parse_with_config("* NEXT Task\n", config);
	expect(
		tree.children[0].title.children[1].value === "NEXT",
		"Config must reach parser",
	);
};

const throws = (fn) => {
	try {
		fn();
		return false;
	} catch {
		return true;
	}
};

const parseToEof = (text) => {
	const session = new parser.OrgParser(text);
	advanceUntilStopped(session);
	return session;
};

// B7: metadata after EOF but before finalize() must be final.
const verifyMetaBeforeFinalize = () => {
	const session = parseToEof("* Task\nbody\n");
	const meta = session.with_meta_info();
	expect(meta.headings[0].end === 12, "Metadata must use finalized ranges");
	session.finalize();
	expect(session.get_meta().headings[0].end === 12, "Finalize keeps final metadata");
	session.free();
};

const verifyMetaRejectsPartialParse = () => {
	const session = new parser.OrgParser("* A\n* B\n");
	session.stop_at(2);
	advanceUntilStopped(session);
	expect(throws(() => session.with_meta_info()), "Partial parse must reject full metadata");
	session.finalize();
	expect(throws(() => session.with_meta_info()), "Partial finalize stays incomplete");
	session.free();
};

const verifyFinalizeDropsStaleMeta = () => {
	const session = parseToEof("#+TITLE: T\n* Task\nbody\n");
	session.with_superficial_info();
	session.finalize();
	expect(Object.keys(session.get_meta()).length === 0, "Finalize must drop stale metadata");
	session.free();
};

// B8: every node is visited once, title → section → children.
const verifyFlatWalk = () => {
	const session = parseToEof("* Task\nbody\n");
	session.finalize();
	const types = session.walk_tree_flat().map((node) => node.type);
	expect(types.filter((type) => type === "title").length === 1, "Title is visited once");
	expect(types.indexOf("title") < types.indexOf("section"), "Title precedes section");
	session.free();
};

// Nested unclosed blocks are reparsed without recursion.
const verifyNestedUnclosedBlocks = () => {
	const text = "#+begin_src js\n".repeat(1000);
	expect(parser.parse(text).end === text.length, "Nested unclosed blocks parse");
};

// Deep headline and list nesting is capped, so no call overflows the stack.
const verifyDeepNesting = () => {
	const headlines = Array.from({ length: 1000 }, (_, i) => `${"*".repeat(i + 1)} h\n`).join("");
	const list = Array.from({ length: 1000 }, (_, i) => `${" ".repeat(i * 2)}- x\n`).join("");
	const text = headlines + list;
	const tree = parser.parse_with_meta(text);
	expect(tree.end === text.length, "Deeply nested document parses");
	expect(tree.meta.headings.length === 1000, "Deep headings keep their metadata");
	const session = parseToEof(text);
	session.finalize();
	expect(session.walk_tree_flat().length > 0, "Deep document can be walked");
	session.free();
};

// Lists inside blocks share the nesting cap: no call overflows the
// stack, and the instance still parses afterwards.
const listsAroundBlocks = (layers, indent) => {
	const items = Array.from({ length: 100 }, (_, level) => `${" ".repeat(indent + 2 * level)}- x\n`).join("");
	if (layers <= 1) return items;
	const blockIndent = " ".repeat(indent + 200);
	const inner = listsAroundBlocks(layers - 1, 0);
	return `${items}${blockIndent}#+begin_layer${layers}\n${inner}${blockIndent}#+end_layer${layers}\n`;
};

const verifyNestingAcrossBlocks = () => {
	const text = listsAroundBlocks(12, 0);
	const tree = parser.parse_with_meta(text);
	expect(tree.end === text.length, "Lists inside blocks parse");
	const flat = parser.parse_flat(text);
	expect(flat.types.length > 0, "Lists inside blocks flatten");
	flat.free();
	expect(parser.parse("ok").end === 2, "Parser works after deep block nesting");
};

// The flat tree rebuilds into exactly the nested tree of parse().
const SLOT_FIELDS = ["children", "title", "section"];
const textColumn = (text, ends) => {
	let start = 0;
	return (index) => {
		if (ends[index] < 0) return undefined;
		const item = text.slice(start, ends[index]);
		start = ends[index];
		return item;
	};
};

const rootMeta = (metaJson, headingsText, headingEnds) => {
	if (metaJson === undefined) return {};
	const meta = JSON.parse(metaJson);
	const headingAt = textColumn(headingsText, headingEnds);
	if (Array.isArray(meta.headings)) meta.headings = Array.from(headingEnds, (_, index) => JSON.parse(headingAt(index)));
	return { meta };
};

const rebuildFlat = (flat) => {
	const names = flat.typeNames;
	const [types, starts, ends, parents, slots] = [flat.types, flat.starts, flat.ends, flat.parents, flat.slots];
	const valueAt = textColumn(flat.valueText, flat.valueEnds);
	const extraAt = textColumn(flat.extrasText, flat.extrasEnds);
	const meta = rootMeta(flat.metaJson, flat.headingsText, flat.headingEnds);
	flat.free();
	const nodes = Array.from(types, (type, index) => {
		const value = valueAt(index);
		const extra = extraAt(index);
		return {
			type: names[type],
			start: starts[index],
			end: ends[index],
			...(value === undefined ? {} : { value }),
			...(extra === undefined ? {} : JSON.parse(extra)),
		};
	});
	Object.assign(nodes[0], meta);
	nodes.forEach((node, index) => {
		if (parents[index] < 0) return;
		const parent = nodes[parents[index]];
		const field = SLOT_FIELDS[slots[index]];
		if (field === "children") (parent.children ??= []).push(node);
		else parent[field] = node;
	});
	return nodes[0];
};

const verifyFlatTree = () => {
	const corpus = JSON.parse(readFileSync(new URL("../tests/fixtures/corpus.json", import.meta.url), "utf8"));
	const deep = Array.from({ length: 300 }, (_, i) => `${" ".repeat(i * 2)}- x\n`).join("");
	const inputs = [...corpus.map((entry) => entry.text), "", "* Привет 😀 :тег:\n- [ ] a :: b\n", deep];
	inputs.forEach((text) => {
		assert.deepStrictEqual(rebuildFlat(parser.parse_flat(text)), parser.parse(text));
		assert.deepStrictEqual(rebuildFlat(parser.parse_flat_with_meta(text)), parser.parse_with_meta(text));
	});
};

const verifyMetaReplacedDuringHeadingExport = () => {
	const text = `* Parent\n${Array.from({ length: 5000 }, (_, i) => `** Child ${i}\nbody\n`).join("")}`;
	const countFinishSteps = () => {
		const counting = new parser.OrgParser(text);
		while (!counting.advance());
		let steps = 1;
		while (!counting.finishStep()) steps += 1;
		counting.free();
		return steps;
	};
	const steps = countFinishSteps();
	const interleaved = new parser.OrgParser(text);
	while (!interleaved.advance());
	for (let step = 1; step < steps - 1; step += 1) interleaved.finishStep();
	const superficial = interleaved.with_superficial_info();
	while (!interleaved.finishStep());
	const rebuilt = rebuildFlat(interleaved.takeFlat());
	interleaved.free();
	assert.deepStrictEqual(rebuilt.meta.headings, superficial.headings);
};

const verifyCustomHeadingsKeyword = () => {
	["#+HEADINGS: custom\n", "#+HEADINGS: custom\n* Fake\n"].forEach((text) => {
		assert.deepStrictEqual(rebuildFlat(parser.parse_flat_with_meta(text)), parser.parse_with_meta(text));
	});
};

verifyFullParse();
verifyFlatTree();
verifyMetaReplacedDuringHeadingExport();
verifyCustomHeadingsKeyword();
verifyNestedUnclosedBlocks();
verifyDeepNesting();
verifyNestingAcrossBlocks();
verifyPartialParse();
verifyMetaBeforeFinalize();
verifyMetaRejectsPartialParse();
verifyFinalizeDropsStaleMeta();
verifyFlatWalk();
verifyMetaPositions();
verifyDiff();
verifyConfig();
const timestamp = parser.parse_org_timestamp("<2025-01-01 Wed>");
expect(timestamp.date === "2025-01-01", "Timestamp parser must be exported");
expect(!("start" in timestamp) && !("end" in timestamp), "Timestamp result has no positions");
