import type { FlatOrgTree } from 'orgnote-parser';
import { OrgParser } from 'orgnote-parser';
import { to } from '../utils/to-error';
import { OrgTreeBuilder } from './model/build-tree';
import type { OrgNode } from './model/org-node';
import { assertParserReady } from './runtime';

/**
 * A parse that runs in slices, for callers that must yield between them (the
 * editor): each `advance()` does a bounded piece of parsing, then of building
 * the tree. Positions are UTF-16 offsets.
 */
export interface OrgParseSession {
  /** Do the next slice of work; `true` once the tree is ready. */
  advance(): boolean;
  /**
   * Stop at the end of the line holding `pos`, so the tree covers whole
   * lines; an earlier stop wins. A stop on the last line is ignored and the
   * parse completes. Ignored once parsing has ended.
   */
  stopAt(pos: number): void;
  /** How far the text has been parsed. */
  readonly parsedPos: number;
  /** Where the parse stops (a line end), unless it parses the whole text. */
  readonly stoppedAt: number | undefined;
  /**
   * The tree, finishing any remaining work at once; the session is released
   * afterwards. Only a complete parse carries document metadata on `root.meta`.
   */
  finish(): OrgNode;
  /** Release the session without building a tree. Safe to call repeatedly. */
  dispose(): void;
}

class WasmParseSession implements OrgParseSession {
  private parser?: OrgParser;
  private parsingEnded = false;
  private flatReady = false;
  private builder?: OrgTreeBuilder;
  private tree?: OrgNode;
  private stop?: number;
  private lastParsedPos = 0;

  constructor(text: string) {
    this.parser = new OrgParser(text);
  }

  advance(): boolean {
    if (this.tree) return true;
    if (this.builder) return this.buildStep(this.builder);
    const parser = this.active();
    if (this.parsingEnded) this.finishStep(parser);
    else this.parseStep(parser);
    return false;
  }

  stopAt(pos: number): void {
    if (this.parsingEnded || this.tree) return;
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
    while (!this.advance());
    return this.tree as OrgNode;
  }

  dispose(): void {
    this.releaseParser();
    this.builder = undefined;
  }

  private parseStep(parser: OrgParser): void {
    this.parsingEnded = this.guard(() => parser.advance());
    this.lastParsedPos = parser.parsed_pos();
    this.stop = parser.stopped_at();
  }

  /**
   * Rust finishing steps, then (in a step of its own) the copy of the flat
   * tree into JS; after that the WASM session is no longer needed.
   */
  private finishStep(parser: OrgParser): void {
    if (!this.flatReady) {
      this.flatReady = this.guard(() => parser.finishStep());
      return;
    }
    const flat = this.guard(() => parser.takeFlat());
    this.builder = this.guard(() => new OrgTreeBuilder(flat as FlatOrgTree));
    this.releaseParser();
  }

  private buildStep(builder: OrgTreeBuilder): boolean {
    this.tree = this.guard(() => builder.step());
    if (this.tree) this.builder = undefined;
    return !!this.tree;
  }

  private releaseParser(): void {
    this.parser?.free();
    this.parser = undefined;
  }

  private active(): OrgParser {
    if (!this.parser) throw new Error('OrgParseSession: the session is released');
    return this.parser;
  }

  /** A failed call leaves the session unusable: release it, then rethrow. */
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
