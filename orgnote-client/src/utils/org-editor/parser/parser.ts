import type { OrgModeParserConfig } from './config';
import { orgHighlightStyle } from './syntax-highlighting';
import { buildSyntaxTree } from './syntax-tree';
import { documentParse } from './document-parse';
import {
  Language,
  LanguageSupport,
  defineLanguageFacet,
  syntaxHighlighting,
} from '@codemirror/language';
import type { Input, PartialParse, Tree } from '@lezer/common';
import { Parser } from '@lezer/common';
import type { OrgNode } from 'orgnote-api/parser';
import { createParseSession } from 'orgnote-api/parser';

let lastParsedOrgNode: OrgNode | null = null;

export const getLastParsedOrgNode = (): OrgNode | null => lastParsedOrgNode;

class OrgNodeParser extends Parser {
  private startedParses = 0;
  private publishedParse = 0;

  constructor(private config?: OrgModeParserConfig) {
    super();
  }

  /**
   * Parses in slices: `advance()` returns null until the Rust session has
   * parsed the text or reached `stopAt`, so CodeMirror can yield in between.
   * Org is a top-level language, so the input is read whole; fragments are
   * not reused yet (see docs/plan/rust-parser-replacement.md, P6). A session
   * is released when it builds its tree; one CodeMirror drops unfinished is
   * released by the garbage collector.
   */
  createParse(input: Input): PartialParse {
    const doc = input.read(0, input.length);
    const session = createParseSession(doc);
    const parseId = ++this.startedParses;
    let tree: Tree | undefined;
    const finish = (): Tree => {
      tree ??= this.finishParse(session.finish(), doc, parseId);
      return tree;
    };

    return {
      advance: (): Tree | null => (session.advance() ? finish() : null),
      get parsedPos() {
        return session.parsedPos;
      },
      stopAt: (pos: number) => session.stopAt(pos),
      get stoppedAt() {
        return session.stoppedAt ?? null;
      },
    };
  }

  /** Publish the tree unless a parse started later already published one. */
  private finishParse(orgNode: OrgNode, doc: string, parseId: number): Tree {
    if (parseId > this.publishedParse) {
      this.publishedParse = parseId;
      lastParsedOrgNode = orgNode;
      this.config?.orgAstChanged?.(orgNode);
    }
    return buildSyntaxTree(orgNode, doc, this.config?.wrap);
  }
}

function initLanguage(config?: OrgModeParserConfig): Language {
  const facet = defineLanguageFacet();
  const parser = new OrgNodeParser(config);
  const orgModeLanguage = new Language(facet, parser, [], 'org-mode');
  return orgModeLanguage;
}

export function orgMode(config?: OrgModeParserConfig): LanguageSupport {
  return new LanguageSupport(initLanguage(config), [
    syntaxHighlighting(orgHighlightStyle),
    documentParse,
  ]);
}
