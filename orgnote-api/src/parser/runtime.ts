import initWasm, { __wbg_reset_state, initSync } from 'orgnote-parser';
import type { InitInput, SyncInitInput } from 'orgnote-parser';
import { ParserNotReadyError } from './parser-not-ready-error';
import { to } from '../utils/to-error';

let ready = false;
let loading: Promise<void> | undefined;

export const isParserReady = (): boolean => ready;

// The generated glue decides whether to fetch before a promised source
// resolves, so a promised URL must be resolved first.
const loadModule = (source: InitInput | undefined) =>
  initWasm(source === undefined ? undefined : { module_or_path: source });

/**
 * Load the parser WASM once, asynchronously. Browsers need this at startup:
 * they refuse to compile large modules synchronously on the main thread.
 * Without `source` the module is fetched next to the parser package.
 */
export const initParser = (
  source?: InitInput | Promise<InitInput>
): Promise<void> => {
  if (ready) return Promise.resolve();
  loading ??= Promise.resolve(source)
    .then(loadModule)
    .then(() => {
      ready = true;
    })
    .catch((error: unknown) => {
      loading = undefined;
      throw error;
    });
  return loading;
};

/** Load the parser WASM synchronously from its bytes: Node, tests, workers. */
export const initParserSync = (module: SyncInitInput): void => {
  if (ready) return;
  initSync({ module });
  ready = true;
};

export const assertParserReady = (): void => {
  if (!ready) throw new ParserNotReadyError();
};

let instanceGeneration = 0;

export const parserGeneration = (): number => instanceGeneration;

const isWasmTrap = (error: unknown): boolean =>
  error instanceof WebAssembly.RuntimeError ||
  (error instanceof Error && isWasmTrap(error.cause));

export const recoverFromTrap = (error: unknown): void => {
  if (!ready || !isWasmTrap(error)) return;
  __wbg_reset_state();
  instanceGeneration += 1;
};

export const callParser = <T>(call: () => T): T => {
  assertParserReady();
  const result = to(call)();
  if (result.isOk()) return result.value;
  recoverFromTrap(result.error);
  throw result.error;
};
