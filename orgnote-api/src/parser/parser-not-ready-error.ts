/** Thrown when the parser is used before `initParser()` or `initParserSync()`. */
export class ParserNotReadyError extends Error {
  constructor() {
    super('Org parser is not initialized: call initParser() at startup');
    this.name = 'ParserNotReadyError';
  }
}
