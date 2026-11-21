import { readFileSync } from 'fs';
import { createRequire } from 'module';
import { dirname, join } from 'path';

const require = createRequire(import.meta.url);

/** Inputs of the parser's comparison corpus (synthetic Org documents). */
export const readCorpusInputs = (): string[] => {
  const dist = dirname(
    require.resolve('orgnote-parser/orgnote_parser_bg.wasm')
  );
  const corpus = JSON.parse(
    readFileSync(join(dist, '..', 'tests', 'compat', 'corpus.json'), 'utf8')
  );
  return corpus.map((entry: { text: string }) => entry.text);
};
