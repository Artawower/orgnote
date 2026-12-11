import type { OrgModeParserConfig } from './config';
import { orgHighlightStyle } from './syntax-highlighting';
import { OrgPartialParse } from './org-partial-parse';
import { documentParse } from './document-parse';
import {
  DocInput,
  Language,
  LanguageSupport,
  defineLanguageFacet,
  syntaxHighlighting,
} from '@codemirror/language';
import type { Input, PartialParse } from '@lezer/common';
import { Parser } from '@lezer/common';
import type { Extension, Text } from '@codemirror/state';
import { ViewPlugin } from '@codemirror/view';
import type { OrgNode } from 'orgnote-api/parser';
import { createParseSession, parseOrg } from 'orgnote-api/parser';

let lastParsedOrgNode: OrgNode | null = null;
const fullTrees = new WeakMap<Text, OrgNode>();

export const getLastParsedOrgNode = (): OrgNode | null => lastParsedOrgNode;

const rememberFullTree = (doc: Text | undefined, root: OrgNode): void => {
  if (doc && root.end >= doc.length) fullTrees.set(doc, root);
};

export const orgTreeOf = (doc: Text): OrgNode => {
  const known = fullTrees.get(doc);
  if (known) return known;
  const root = parseOrg(doc.toString());
  fullTrees.set(doc, root);
  return root;
};

interface CompletedParse {
  parse: OrgPartialParse;
  root: OrgNode;
  parseId: number;
  doc?: Text;
}

export const STALE_PARSE_MS = 1000;

class OrgNodeParser extends Parser {
  private startedParses = 0;
  private publishedParse = 0;
  private lastStaleCheck = 0;
  private readonly lastAdvanced = new Map<OrgPartialParse, number>();

  constructor(private config?: OrgModeParserConfig) {
    super();
  }

  createParse(input: Input): PartialParse {
    const text = input.read(0, input.length);
    const parseId = ++this.startedParses;
    const doc = input instanceof DocInput ? input.doc : undefined;
    const parse: OrgPartialParse = new OrgPartialParse({
      startSession: () => createParseSession(text),
      text,
      parsers: this.config?.wrap,
      onAdvance: () => this.markAdvanced(parse),
      onTree: (root) => this.complete({ parse, root, parseId, doc }),
      onTimings: this.config?.onParseTimings,
    });
    return parse;
  }

  releaseUnfinishedParses(): void {
    this.lastAdvanced.forEach((_, parse) => parse.releaseUnfinishedSession());
    this.lastAdvanced.clear();
  }

  private markAdvanced(parse: OrgPartialParse): void {
    const now = performance.now();
    this.lastAdvanced.set(parse, now);
    if (now - this.lastStaleCheck < STALE_PARSE_MS) return;
    this.lastStaleCheck = now;
    this.releaseStaleParses(now);
  }

  private releaseStaleParses(now: number): void {
    this.lastAdvanced.forEach((advancedAt, parse) => {
      if (now - advancedAt < STALE_PARSE_MS) return;
      parse.releaseUnfinishedSession();
      this.lastAdvanced.delete(parse);
    });
  }

  private complete({ parse, root, parseId, doc }: CompletedParse): void {
    this.lastAdvanced.delete(parse);
    if (parseId <= this.publishedParse) return;
    this.publishedParse = parseId;
    lastParsedOrgNode = root;
    rememberFullTree(doc, root);
    this.config?.orgAstChanged?.(root);
  }
}

const releaseParsesOnDestroy = (parser: OrgNodeParser): Extension =>
  ViewPlugin.define(() => ({ destroy: () => parser.releaseUnfinishedParses() }));

export function orgMode(config?: OrgModeParserConfig): LanguageSupport {
  const parser = new OrgNodeParser(config);
  const language = new Language(defineLanguageFacet(), parser, [], 'org-mode');
  return new LanguageSupport(language, [
    syntaxHighlighting(orgHighlightStyle),
    documentParse,
    releaseParsesOnDestroy(parser),
  ]);
}
