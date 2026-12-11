import type { PartialParse, Tree } from '@lezer/common';
import type { OrgNode, OrgParseSession } from 'orgnote-api/parser';
import { isNullable, isPresent, to } from 'orgnote-api/utils';
import type { NestedParsers } from './syntax-tree';
import { SyntaxTreeBuilder } from './syntax-tree';
import type { ParseOutcome, ParseTimings } from './parse-timings';
import { StepTimer } from './parse-timings';

export interface OrgPartialParseOptions {
  startSession: () => OrgParseSession;
  text: string;
  parsers?: NestedParsers;
  onAdvance: () => void;
  onTree: (root: OrgNode) => void;
  onTimings?: (timings: ParseTimings) => void;
}

export class OrgPartialParse implements PartialParse {
  private session?: OrgParseSession;
  private requestedStop?: number;
  private root?: OrgNode;
  private builder?: SyntaxTreeBuilder;
  private tree?: Tree;
  private timer = new StepTimer();

  constructor(private readonly options: OrgPartialParseOptions) {}

  advance(): Tree | null {
    if (this.tree) return this.tree;
    const result = to(() => this.timer.time(() => this.work()))();
    if (result.isErr()) {
      this.reportTimings('failed');
      throw result.error;
    }
    if (result.value) this.reportTimings(isNullable(this.stoppedAt) ? 'complete' : 'stopped');
    return result.value;
  }

  get parsedPos(): number {
    return this.session?.parsedPos ?? 0;
  }

  stopAt(pos: number): void {
    if (!this.session) {
      this.requestedStop = Math.min(this.requestedStop ?? pos, pos);
      return;
    }
    this.session.stopAt(pos);
    this.requestedStop = this.session.stoppedAt;
  }

  get stoppedAt(): number | null {
    return this.session?.stoppedAt ?? null;
  }

  releaseUnfinishedSession(): void {
    this.reportTimings('abandoned');
    if (this.root) return;
    this.session?.dispose();
    this.session = undefined;
  }

  private work(): Tree | null {
    this.options.onAdvance();
    return this.step();
  }

  private reportTimings(outcome: ParseOutcome): void {
    if (this.timer.isEmpty) return;
    const summary = this.timer.summary();
    this.timer = new StepTimer();
    this.options.onTimings?.({
      ...summary,
      outcome,
      documentLength: this.options.text.length,
      coveredLength: this.root?.end ?? this.parsedPos,
    });
  }

  private step(): Tree | null {
    if (this.builder) return this.buildStep(this.builder);
    const session = this.activeSession();
    if (session.advance()) this.startSyntaxTree(session);
    return null;
  }

  private activeSession(): OrgParseSession {
    if (this.session) return this.session;
    this.session = this.options.startSession();
    if (isPresent(this.requestedStop)) this.session.stopAt(this.requestedStop);
    return this.session;
  }

  private startSyntaxTree(session: OrgParseSession): void {
    const { text, parsers } = this.options;
    this.root = session.finish();
    this.builder = new SyntaxTreeBuilder(this.root, text, parsers);
  }

  private buildStep(builder: SyntaxTreeBuilder): Tree | null {
    const tree = builder.step();
    if (!tree || !this.root) return null;
    this.options.onTree(this.root);
    this.builder = undefined;
    this.tree = tree;
    return tree;
  }
}
