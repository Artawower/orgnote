import { defineBoot } from '@quasar/app-vite/wrappers';
import { initParser } from 'orgnote-api/parser';
import { to } from 'orgnote-api/utils';
import wasmUrl from 'orgnote-parser/orgnote_parser_bg.wasm?url';
import { logger } from 'src/boot/logger';

export default defineBoot(async () => {
  const result = await to(initParser, 'Failed to load the Org parser')(wasmUrl);
  if (result.isOk()) return;
  logger.error(result.error.message);
  throw result.error;
});
