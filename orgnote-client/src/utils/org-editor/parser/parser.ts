import type { OrgModeParserConfig } from './config';
import { orgHighlightStyle } from './syntax-highlighting';
import { OrgPartialParse } from './org-partial-parse';
import { documentParse } from './document-parse';
import {
  Language,
  LanguageSupport,
  defineLanguageFacet,
  syntaxHighlighting,
} from '@codemirror/language';
import type { Input, PartialParse } from '@lezer/common';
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
   * Parses in bounded steps (see {@link OrgPartialParse}), so CodeMirror can
   * yield in between. Org is a top-level language, so the input is read
   * whole; fragments are not reused yet (see
   * docs/plan/rust-parser-replacement.md, P6). The WASM session is released
   * once the Org tree is flat; one CodeMirror drops before that is released
   * by the garbage collector.
   */
  createParse(input: Input): PartialParse {
    const text = input.read(0, input.length);
    const parseId = ++this.startedParses;
    return new OrgPartialParse({
      session: createParseSession(text),
      text,
      parsers: this.config?.wrap,
      onTree: (root) => this.publish(root, parseId),
    });
  }

  /** Publish the tree unless a parse started later already published one. */
  private publish(root: OrgNode, parseId: number): void {
    if (parseId <= this.publishedParse) return;
    this.publishedParse = parseId;
    lastParsedOrgNode = root;
    this.config?.orgAstChanged?.(root);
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
