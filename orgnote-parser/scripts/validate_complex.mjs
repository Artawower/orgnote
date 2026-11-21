#!/usr/bin/env node
/**
 * Compares the Rust WASM parser with the pinned TypeScript baseline on the
 * synthetic corpus in tests/compat. See tests/compat/README.md.
 *
 * Usage:
 *   npm ci --prefix scripts/compat
 *   node scripts/validate_complex.mjs [--verbose] [--update]
 *
 * ORGNOTE_PARSER_PKG selects the wasm-pack `nodejs` output (default: pkg).
 */
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { loadEngines } from "./compat/engines.mjs";
import {
	PASSING_STATUSES,
	evaluateCase,
	readLedger,
	updateLedger,
	writeLedger,
} from "./compat/ledger.mjs";
import { runCase } from "./compat/run-case.mjs";

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const CORPUS_PATH = resolve(projectRoot, "tests/compat/corpus.json");
const LEDGER_PATH = resolve(projectRoot, "tests/compat/known-differences.json");
const rustPackageDir = resolve(projectRoot, process.env.ORGNOTE_PARSER_PKG ?? "pkg");
const shouldUpdate = process.argv.includes("--update");
const isVerbose = process.argv.includes("--verbose");

const STATUS_ICONS = { match: "✅", known: "☑️ ", stale: "❌", unrecorded: "❌", changed: "❌", untriaged: "❌" };

const printList = (title, items) => {
	if (items.length === 0) return;
	console.log(`   ${title}:`);
	for (const item of items) console.log(`     • ${item}`);
};

const printResult = ({ id, differences, evaluation }) => {
	const { status, tracking, added, removed } = evaluation;
	const label = tracking.length > 0 ? ` [${tracking.join(", ")}]` : "";
	console.log(`${STATUS_ICONS[status]} ${id}${label} — ${status}, ${differences.length} differences`);
	if (status === "changed") {
		printList("new", added);
		printList("no longer observed", removed);
		return;
	}
	if (status !== "match" && (status !== "known" || isVerbose)) printList("differences", differences);
};

const findCorpusErrors = (corpus, ledger) => {
	const ids = corpus.map(({ id }) => id);
	const duplicates = ids.filter((id, index) => ids.indexOf(id) !== index);
	const orphans = Object.keys(ledger).filter((id) => !ids.includes(id));
	return [
		...duplicates.map((id) => `duplicate corpus id ${id}`),
		...orphans.map((id) => `ledger entry ${id} has no corpus case`),
	];
};

const corpus = JSON.parse(readFileSync(CORPUS_PATH, "utf8"));
const ledger = readLedger(LEDGER_PATH);
const engines = loadEngines(rustPackageDir);
const results = corpus.map((testCase) => {
	const differences = runCase(engines, testCase);
	return { id: testCase.id, differences, evaluation: evaluateCase(differences, ledger[testCase.id]) };
});

if (shouldUpdate) {
	writeLedger(LEDGER_PATH, updateLedger(ledger, results));
	console.log(`Ledger updated: ${LEDGER_PATH}`);
	process.exit(0);
}

console.log(`Baseline: ${engines.ts.name}`);
console.log(`Candidate: ${engines.rust.name} (${rustPackageDir})`);
console.log(`Corpus: ${corpus.length} cases\n`);
results.forEach(printResult);

const corpusErrors = findCorpusErrors(corpus, ledger);
corpusErrors.forEach((error) => console.log(`❌ ${error}`));
const failing = results.filter(({ evaluation }) => !PASSING_STATUSES.has(evaluation.status));
const known = results.filter(({ evaluation }) => evaluation.status === "known");
console.log(
	`\n━━━ ${results.length - failing.length - known.length} match, ${known.length} known differences, ${failing.length + corpusErrors.length} failing ━━━`,
);
if (failing.length > 0 || corpusErrors.length > 0) process.exit(1);
