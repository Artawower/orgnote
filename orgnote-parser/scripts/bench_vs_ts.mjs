#!/usr/bin/env node
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parse, withMetaInfo } from "./compat/node_modules/org-mode-ast/dist/index.js";
import {
	createParseSession,
	initParserSync,
	parseOrgWithMeta,
} from "../../orgnote-api/dist/parser/index.js";

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const WARM_RUNS = Number(process.env.BENCH_RUNS ?? 15);
const P95 = 0.95;

const repeat = (count, line) => Array.from({ length: count }, (_, index) => line(index)).join("");

const clock = (index) =>
	`CLOCK: [2026-01-${String((index % 28) + 1).padStart(2, "0")} Thu 09:00]--[2026-01-${String((index % 28) + 1).padStart(2, "0")} Thu 10:30] =>  1:30\n`;

const logbook = (clocks) => `:LOGBOOK:\n${repeat(clocks, clock)}:END:\n`;

const nested = (index) => {
	const level = (index % 6) + 1;
	const items = repeat(5, (depth) => `${"  ".repeat(depth)}- item ${index}.${depth} *bold* /it/\n`);
	return `${"*".repeat(level)} Heading ${index} :tag:\n${items}`;
};

const unicodeLine = (index) =>
	`* Заголовок ${index} 🌿 :тег:\nТекст с *жирным* и /курсивом/ — 漢字 ${index} [[https://example.com][ссылка]] ✓\n`;

const table = (index) => `Table ${index}\n${repeat(10, (row) => `| ${row} | cell ${index} | *b* | ${row * index} |\n`)}\n`;

const synthetic = (index) =>
	`* TODO [#A] Task ${index} :work:rust:\nSCHEDULED: <2026-01-01 Thu +1d>\nParagraph with *bold* and [[id:${index}][note]].\n\n`;

export const CORPUS = {
	"clocks-100": `* Task\n${logbook(100)}`,
	"clocks-200": `* Task\n${logbook(200)}`,
	"clocks-400": `* Task\n${logbook(400)}`,
	"many-logbooks": repeat(500, (index) => `* Task ${index}\n${logbook(2)}Note ${index}\n`),
	"nested-headings-lists": repeat(2000, nested),
	unicode: repeat(2000, unicodeLine),
	tables: repeat(200, table),
	"single-long-line": `${repeat(8000, (index) => `word *bold${index}* /it/ [[https://example.com][l${index}]] `)}\n`,
	"large-synthetic": repeat(7500, synthetic),
};

const time = (run) => {
	const start = performance.now();
	run();
	return performance.now() - start;
};

const percentile = (values, fraction) => {
	const sorted = [...values].sort((a, b) => a - b);
	return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * fraction))];
};

const longestSessionStep = (text) => {
	const session = createParseSession(text);
	let longest = 0;
	let done = false;
	while (!done) {
		const start = performance.now();
		done = session.advance();
		longest = Math.max(longest, performance.now() - start);
	}
	return longest;
};

const ENGINES = {
	ts: (text) => withMetaInfo(parse(text)),
	rust: (text) => parseOrgWithMeta(text),
};

const measure = (name, text) => {
	const cold = Object.fromEntries(Object.entries(ENGINES).map(([engine, run]) => [engine, time(() => run(text))]));
	const warm = Object.fromEntries(
		Object.entries(ENGINES).map(([engine, run]) => [
			engine,
			Array.from({ length: WARM_RUNS }, () => time(() => run(text))),
		]),
	);
	const rustSteps = Array.from({ length: 3 }, () => longestSessionStep(text));
	return {
		name,
		kb: Math.round(text.length / 1024),
		tsCold: cold.ts,
		rustCold: cold.rust,
		tsMedian: percentile(warm.ts, 0.5),
		rustMedian: percentile(warm.rust, 0.5),
		tsP95: percentile(warm.ts, P95),
		rustP95: percentile(warm.rust, P95),
		rustLongestStep: Math.max(...rustSteps),
	};
};

const format = (value) => value.toFixed(1);

const printRow = (row) =>
	console.log(
		[
			row.name.padEnd(22),
			String(row.kb).padStart(5),
			format(row.tsCold).padStart(8),
			format(row.rustCold).padStart(8),
			format(row.tsMedian).padStart(8),
			format(row.rustMedian).padStart(8),
			format(row.tsP95).padStart(8),
			format(row.rustP95).padStart(8),
			format(row.tsMedian / row.rustMedian).padStart(7),
			format(row.rustLongestStep).padStart(9),
		].join(" "),
	);

initParserSync(readFileSync(resolve(projectRoot, "dist/orgnote_parser_bg.wasm")));
const selected = process.argv.slice(2);
const names = selected.length > 0 ? selected : Object.keys(CORPUS);
console.log(
	`${"case".padEnd(22)} ${"KB".padStart(5)} ${"ts cold".padStart(8)} ${"rs cold".padStart(8)} ${"ts p50".padStart(8)} ${"rs p50".padStart(8)} ${"ts p95".padStart(8)} ${"rs p95".padStart(8)} ${"speedup".padStart(7)} ${"rs step".padStart(9)}`,
);
if (process.argv[1]?.endsWith("bench_vs_ts.mjs")) names.forEach((name) => printRow(measure(name, CORPUS[name])));
