import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parse, parseOrgTimestamp, withMetaInfo } from "org-mode-ast";

const require = createRequire(import.meta.url);
const TS_PACKAGE_JSON = join(
	dirname(fileURLToPath(import.meta.url)),
	"node_modules/org-mode-ast/package.json",
);

const CRATE_PACKAGE_JSON = join(
	dirname(fileURLToPath(import.meta.url)),
	"../../package.json",
);

const readVersion = (packageJsonPath) =>
	JSON.parse(readFileSync(packageJsonPath, "utf8")).version;

const createTsEngine = () => ({
	name: `org-mode-ast@${readVersion(TS_PACKAGE_JSON)}`,
	parseTree: (text) => withMetaInfo(parse(text)).toJson(),
	parseTimestamp: (raw) => parseOrgTimestamp(raw),
});

const createRustEngine = (packageDir) => {
	const wasm = require(join(packageDir, "orgnote_parser.js"));
	return {
		name: `orgnote-parser@${readVersion(CRATE_PACKAGE_JSON)}`,
		parseTree: (text) => wasm.parse_with_meta(text),
		parseTimestamp: (raw) => wasm.parse_org_timestamp(raw),
		wasm,
	};
};

export const loadEngines = (rustPackageDir) => ({
	ts: createTsEngine(),
	rust: createRustEngine(rustPackageDir),
});

export const capture = (fn) => {
	try {
		return { ok: true, value: fn() };
	} catch (error) {
		return { ok: false, error: String(error?.message ?? error) };
	}
};
