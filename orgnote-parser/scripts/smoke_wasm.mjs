import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";

const loadModule = createRequire(import.meta.url);
const parser = loadModule("../pkg/orgnote_parser.js");

const expect = (condition, message) => {
	if (!condition) throw new TypeError(message);
};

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

const parseInSession = (text, stop) => {
	const session = new parser.OrgParser(text);
	if (stop !== undefined) session.stop_at(stop);
	while (!session.advance());
	const stoppedAt = session.stopped_at();
	while (!session.finishStep());
	const tree = rebuildFlat(session.takeFlat());
	session.free();
	return { tree, stoppedAt };
};

const parseFlatWithMeta = (text) => rebuildFlat(parser.parse_flat_with_meta(text));

const verifySessionMatchesOneShotParse = () => {
	const corpus = JSON.parse(readFileSync(new URL("../tests/fixtures/corpus.json", import.meta.url), "utf8"));
	const inputs = [...corpus.map((entry) => entry.text), "", "* Привет 😀 :тег:\n- [ ] a :: b\n"];
	inputs.forEach((text) => assert.deepStrictEqual(parseInSession(text).tree, parseFlatWithMeta(text)));
};

const verifyUtf16RangesAndMetadata = () => {
	const text = "#+TITLE: Fake note\n* TODO Привет 😀 :тег:\nSCHEDULED: <2026-01-10 Sat 10:00-11:30>\n";
	const tree = parseFlatWithMeta(text);
	expect(tree.end === text.length, "Root range is in UTF-16 code units");
	expect(tree.meta.title === "Fake note", "Root metadata has the title");
	expect(tree.meta.headings[0].scheduled.to === "2026-01-10T11:30", "Heading metadata has the time range");
	expect(parser.parse_flat(text).metaJson === undefined, "parse_flat has no metadata");
};

const verifyStoppedSession = () => {
	const text = "#+TITLE: Fake note\n" + "* Heading\nbody\n".repeat(200);
	const { tree, stoppedAt } = parseInSession(text, 40);
	expect(stoppedAt >= 40 && stoppedAt < text.length, "A stop is reported at a line end");
	expect(tree.end === stoppedAt, "A stopped tree ends at the stop");
	expect(tree.meta === undefined, "A stopped parse has no metadata");
};

const listsAroundBlocks = (layers, indent) => {
	const items = Array.from({ length: 100 }, (_, level) => `${" ".repeat(indent + 2 * level)}- x\n`).join("");
	if (layers <= 1) return items;
	const blockIndent = " ".repeat(indent + 200);
	const inner = listsAroundBlocks(layers - 1, 0);
	return `${items}${blockIndent}#+begin_layer${layers}\n${inner}${blockIndent}#+end_layer${layers}\n`;
};

const verifyDeepNesting = () => {
	const headlines = Array.from({ length: 1000 }, (_, i) => `${"*".repeat(i + 1)} h\n`).join("");
	const list = Array.from({ length: 1000 }, (_, i) => `${" ".repeat(i * 2)}- x\n`).join("");
	const inputs = [headlines + list, "#+begin_src js\n".repeat(1000), listsAroundBlocks(12, 0)];
	inputs.forEach((text) => expect(parseFlatWithMeta(text).end === text.length, "Deep nesting parses to the end"));
	expect(parseFlatWithMeta(headlines).meta.headings.length === 1000, "Deep headings keep their metadata");
	expect(parseFlatWithMeta("ok").end === 2, "The parser still works after deep nesting");
};

const verifyCustomHeadingsKeyword = () => {
	["#+HEADINGS: custom\n", "#+HEADINGS: custom\n* Fake\n"].forEach((text) => {
		expect(parseFlatWithMeta(text).meta.headings === "custom", "A custom HEADINGS keyword keeps its value");
	});
};

const verifyTimestamps = () => {
	expect(parser.parse_org_timestamp("<2025-01-01 Wed>").date === "2025-01-01", "A timestamp parses");
	expect(parser.parse_org_timestamp("<2025-01-01 Wed>--<2025-01-03 Fri 15:45>").to === "2025-01-03T15:45", "A range keeps its end");
	expect(parser.parse_org_timestamp("not a date") === null, "Text that is no timestamp gives null");
};

const verifyTrapRecoveryHook = () => {
	expect(typeof parser.__wbg_reset_state === "function", "The build exports the reset function used after a trap");
};

verifySessionMatchesOneShotParse();
verifyUtf16RangesAndMetadata();
verifyStoppedSession();
verifyDeepNesting();
verifyCustomHeadingsKeyword();
verifyTimestamps();
verifyTrapRecoveryHook();
