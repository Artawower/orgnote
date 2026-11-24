import { OrgParser } from 'orgnote-parser';
import { to } from '../utils/to-error';
import { buildOrgTree } from './model/build-tree';
import type { OrgNode } from './model/org-node';
import { assertParserReady } from './runtime';

/**
 * A parse that runs in slices, for callers that must yield between them (the
 * editor). Positions are UTF-16 offsets.
 */
export interface OrgParseSession {
  /** Parse the next slice; `true` once the parse is complete or stopped. */
  advance(): boolean;
  /**
   * Stop at the end of the line holding `pos`, so the tree covers whole
   * lines; an earlier stop wins. A stop on the last line is ignored and the
   * parse completes.
   */
  stopAt(pos: number): void;
  /** How far the text has been parsed. */
  readonly parsedPos: number;
  /** Where the parse stops (a line end), unless it parses the whole text. */
  readonly stoppedAt: number | undefined;
  /**
   * The tree parsed so far, built once; the session is released afterwards.
   * Only a complete parse carries document metadata on `root.meta`.
   */
  finish(): OrgNode;
  /** Release the session without building a tree. Safe to call repeatedly. */
  dispose(): void;
}

class WasmParseSession implements OrgParseSession {
  private parser?: OrgParser;
  private stop?: number;
  private finished = false;
  private lastParsedPos = 0;
  private tree?: OrgNode;

  constructor(text: string) {
    this.parser = new OrgParser(text);
  }

  advance(): boolean {
    if (this.finished) return true;
    const parser = this.active();
    this.finished = this.guard(() => parser.advance());
    this.lastParsedPos = parser.parsed_pos();
    this.stop = parser.stopped_at();
    return this.finished;
  }

  stopAt(pos: number): void {
    if (this.finished) return;
    const parser = this.active();
    this.guard(() => parser.stop_at(pos));
    this.stop = parser.stopped_at();
  }

  get parsedPos(): number {
    return this.lastParsedPos;
  }

  get stoppedAt(): number | undefined {
    return this.stop;
  }

  finish(): OrgNode {
    if (this.tree) return this.tree;
    const parser = this.active();
    const flat = this.guard(() => parser.finishFlat());
    this.tree = this.guard(() => buildOrgTree(flat));
    this.finished = true;
    this.dispose();
    return this.tree;
  }

  dispose(): void {
    this.parser?.free();
    this.parser = undefined;
  }

  private active(): OrgParser {
    if (!this.parser) throw new Error('OrgParseSession: the session is released');
    return this.parser;
  }

  /** A failed call leaves the WASM session unusable: release it, then rethrow. */
  private guard<T>(call: () => T): T {
    const result = to(call, 'OrgParseSession: parsing failed')();
    if (result.isOk()) return result.value;
    this.dispose();
    throw result.error;
  }
}

/** Start a parse of `text` that runs in slices (see {@link OrgParseSession}). */
export const createParseSession = (text: string): OrgParseSession => {
  assertParserReady();
  return new WasmParseSession(text);
};
