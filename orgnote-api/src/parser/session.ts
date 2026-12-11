import type { FlatOrgTree } from 'orgnote-parser';
import { OrgParser } from 'orgnote-parser';
import { to } from '../utils/to-error';
import { OrgTreeBuilder } from './model/build-tree';
import type { OrgNode } from './model/org-node';
import { callParser, parserGeneration, recoverFromTrap } from './runtime';

export interface OrgParseSession {
  advance(): boolean;
  stopAt(pos: number): void;
  readonly parsedPos: number;
  readonly stoppedAt: number | undefined;
  finish(): OrgNode;
  dispose(): void;
}

class WasmParseSession implements OrgParseSession {
  private parser?: OrgParser;
  private generation = parserGeneration();
  private parsingEnded = false;
  private flatReady = false;
  private builder?: OrgTreeBuilder;
  private tree?: OrgNode;
  private stop?: number;
  private requestedStop?: number;
  private lastParsedPos = 0;

  constructor(private readonly text: string) {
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
    this.requestedStop = Math.min(this.requestedStop ?? pos, pos);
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
    if (this.generation === parserGeneration()) this.parser?.free();
    this.parser = undefined;
  }

  private active(): OrgParser {
    if (this.parser && this.generation !== parserGeneration()) this.restart();
    if (!this.parser) throw new Error('OrgParseSession: the session is released');
    return this.parser;
  }

  private restart(): void {
    this.parser = undefined;
    const parser = this.guard(() => new OrgParser(this.text));
    this.parser = parser;
    this.generation = parserGeneration();
    this.parsingEnded = false;
    this.flatReady = false;
    this.lastParsedPos = 0;
    this.stop = undefined;
    const { requestedStop } = this;
    if (requestedStop === undefined) return;
    this.guard(() => parser.stop_at(requestedStop));
    this.stop = parser.stopped_at();
  }

  private guard<T>(call: () => T): T {
    const result = to(call, 'OrgParseSession: parsing failed')();
    if (result.isOk()) return result.value;
    recoverFromTrap(result.error);
    this.dispose();
    throw result.error;
  }
}

export const createParseSession = (text: string): OrgParseSession =>
  callParser(() => new WasmParseSession(text));
