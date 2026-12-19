import { readFileSync } from 'fs';
import { fileURLToPath } from 'url';

const CORPUS_PATH = fileURLToPath(
  new URL('../../../../orgnote-parser/tests/fixtures/corpus.json', import.meta.url)
);

export const readCorpusInputs = (): string[] =>
  JSON.parse(readFileSync(CORPUS_PATH, 'utf8')).map(
    (entry: { text: string }) => entry.text
  );
