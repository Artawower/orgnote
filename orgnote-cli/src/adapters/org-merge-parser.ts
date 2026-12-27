import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { initParserSync, isParserReady } from 'orgnote-api/parser';
import { to } from 'orgnote-api/utils';
import { getLogger } from '../logger.js';

const loadParser = () => {
  const api = createRequire(import.meta.url).resolve('orgnote-api');
  const wasm = createRequire(api).resolve('orgnote-parser/orgnote_parser_bg.wasm');
  initParserSync(readFileSync(wasm));
};

export const prepareOrgMerge = (): void => {
  if (isParserReady()) return;
  const result = to(loadParser)();
  if (result.isErr()) getLogger().warn('Org parser unavailable. Review heading moves manually.');
};
