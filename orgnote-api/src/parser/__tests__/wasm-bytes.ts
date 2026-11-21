import { readFileSync } from 'fs';
import { createRequire } from 'module';

const require = createRequire(import.meta.url);

/** The parser WASM bytes, resolved through the workspace package. */
export const readParserWasm = (): Buffer =>
  readFileSync(require.resolve('orgnote-parser/orgnote_parser_bg.wasm'));
