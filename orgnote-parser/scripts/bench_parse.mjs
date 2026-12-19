#!/usr/bin/env node
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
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

const parseWithMeta = (text) => parseOrgWithMeta(text);

const measure = (name, text) => {
	const cold = time(() => parseWithMeta(text));
	const warm = Array.from({ length: WARM_RUNS }, () => time(() => parseWithMeta(text)));
	const steps = Array.from({ length: 3 }, () => longestSessionStep(text));
	return {
		name,
		kb: Math.round(text.length / 1024),
		cold,
		median: percentile(warm, 0.5),
		p95: percentile(warm, P95),
		longestStep: Math.max(...steps),
	};
};

const format = (value) => value.toFixed(1);

const printRow = (row) =>
	console.log(
		[
			row.name.padEnd(22),
			String(row.kb).padStart(5),
			format(row.cold).padStart(8),
			format(row.median).padStart(8),
			format(row.p95).padStart(8),
			format(row.longestStep).padStart(9),
		].join(" "),
	);

initParserSync(readFileSync(resolve(projectRoot, "dist/orgnote_parser_bg.wasm")));
const selected = process.argv.slice(2);
const names = selected.length > 0 ? selected : Object.keys(CORPUS);
if (process.argv[1]?.endsWith("bench_parse.mjs")) {
	console.log(
		`${"case".padEnd(22)} ${"KB".padStart(5)} ${"cold".padStart(8)} ${"p50".padStart(8)} ${"p95".padStart(8)} ${"step max".padStart(9)}`,
	);
	names.forEach((name) => printRow(measure(name, CORPUS[name])));
}
