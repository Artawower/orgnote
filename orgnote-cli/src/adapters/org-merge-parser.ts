import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { initParserSync, isParserReady } from 'orgnote-api/parser';
import { to } from 'orgnote-api/utils';
import { getLogger } from '../logger.js';

// The published CLI is one bundle with the WASM copied next to it; sources resolve the workspace package.
const parserWasmPath = () => {
  const bundled = fileURLToPath(new URL('./orgnote_parser_bg.wasm', import.meta.url));
  if (existsSync(bundled)) return bundled;
  return createRequire(import.meta.url).resolve('orgnote-parser/orgnote_parser_bg.wasm');
};

const loadParser = () => initParserSync(readFileSync(parserWasmPath()));

export const prepareOrgMerge = (): void => {
  if (isParserReady()) return;
  const result = to(loadParser)();
  if (result.isErr()) getLogger().warn('Org parser unavailable. Review heading moves manually.');
};
