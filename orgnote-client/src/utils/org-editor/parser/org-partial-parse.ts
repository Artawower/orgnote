import type { PartialParse, Tree } from '@lezer/common';
import type { OrgNode, OrgParseSession } from 'orgnote-api/parser';
import type { NestedParsers } from './syntax-tree';
import { SyntaxTreeBuilder } from './syntax-tree';

export interface OrgPartialParseOptions {
  session: OrgParseSession;
  text: string;
  parsers?: NestedParsers;
  /** Called once with the finished Org tree, as its syntax tree is returned. */
  onTree: (root: OrgNode) => void;
}

/**
 * CodeMirror's handle on one parse. Each `advance()` does one bounded step:
 * a parse slice, a step of building the Org tree, then a step of building the
 * syntax tree; it returns null until the syntax tree is ready, so CodeMirror
 * can yield between steps.
 */
export class OrgPartialParse implements PartialParse {
  private root?: OrgNode;
  private builder?: SyntaxTreeBuilder;
  private tree?: Tree;

  constructor(private readonly options: OrgPartialParseOptions) {}

  advance(): Tree | null {
    if (this.tree) return this.tree;
    if (this.builder) return this.buildStep(this.builder);
    if (this.options.session.advance()) this.startSyntaxTree();
    return null;
  }

  get parsedPos(): number {
    return this.options.session.parsedPos;
  }

  stopAt(pos: number): void {
    this.options.session.stopAt(pos);
  }

  get stoppedAt(): number | null {
    return this.options.session.stoppedAt ?? null;
  }

  private startSyntaxTree(): void {
    const { session, text, parsers } = this.options;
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
