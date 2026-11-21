import { readFileSync, writeFileSync } from "node:fs";

export const UNTRIAGED = "untriaged";

export const readLedger = (path) => JSON.parse(readFileSync(path, "utf8"));

export const writeLedger = (path, ledger) =>
	writeFileSync(path, `${JSON.stringify(ledger, null, "\t")}\n`);

const setDifference = (left, right) => left.filter((item) => !right.includes(item));

const statusOf = (differences, entry) => {
	if (!entry) return differences.length === 0 ? "match" : "unrecorded";
	if (differences.length === 0) return "stale";
	const added = setDifference(differences, entry.differences);
	const removed = setDifference(entry.differences, differences);
	if (added.length > 0 || removed.length > 0) return "changed";
	return entry.tracking.includes(UNTRIAGED) ? UNTRIAGED : "known";
};

/** Classifies a case's current differences against its recorded ledger entry. */
export const evaluateCase = (differences, entry) => ({
	status: statusOf(differences, entry),
	tracking: entry?.tracking ?? [],
	added: setDifference(differences, entry?.differences ?? []),
	removed: setDifference(entry?.differences ?? [], differences),
});

export const PASSING_STATUSES = new Set(["match", "known"]);

/** Rebuilds the ledger from current results, keeping existing tracking ids. */
export const updateLedger = (ledger, results) =>
	Object.fromEntries(
		results
			.filter(({ differences }) => differences.length > 0)
			.map(({ id, differences }) => [
				id,
				{ tracking: ledger[id]?.tracking ?? [UNTRIAGED], differences },
			]),
	);
