import type { PartialParse, Tree } from '@lezer/common';
import type { OrgNode, OrgParseSession } from 'orgnote-api/parser';
import { isPresent } from 'orgnote-api/utils';
import type { NestedParsers } from './syntax-tree';
import { SyntaxTreeBuilder } from './syntax-tree';

export interface OrgPartialParseOptions {
  startSession: () => OrgParseSession;
  text: string;
  parsers?: NestedParsers;
  onAdvance: () => void;
  onTree: (root: OrgNode) => void;
}

export class OrgPartialParse implements PartialParse {
  private session?: OrgParseSession;
  private requestedStop?: number;
  private root?: OrgNode;
  private builder?: SyntaxTreeBuilder;
  private tree?: Tree;

  constructor(private readonly options: OrgPartialParseOptions) {}

  advance(): Tree | null {
    if (this.tree) return this.tree;
    this.options.onAdvance();
    if (this.builder) return this.buildStep(this.builder);
    const session = this.activeSession();
    if (session.advance()) this.startSyntaxTree(session);
    return null;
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
    if (this.root) return;
    this.session?.dispose();
    this.session = undefined;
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
