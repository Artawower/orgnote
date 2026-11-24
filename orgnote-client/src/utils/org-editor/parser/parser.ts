import type { OrgModeParserConfig } from './config';
import { orgFoldProps } from './folding';
import { orgIndentProps } from './indent';
import { getOrgNodeId } from './node-ids';
import { orgHighlightStyle } from './syntax-highlighting';
import { documentParse } from './document-parse';
import { orgTagsStyles } from './tags';
import {
  Language,
  LanguageSupport,
  defineLanguageFacet,
  syntaxHighlighting,
} from '@codemirror/language';
import type { Input, PartialParse } from '@lezer/common';
import { NodeType, Parser, Tree } from '@lezer/common';
import type { OrgNode } from 'orgnote-api/parser';
import { NodeType as OrgNodeType, createParseSession } from 'orgnote-api/parser';
import { isPresent } from 'orgnote-api/utils';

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
    return this.convertOrgModeTreeToCmTree(orgNode, doc);
  }

  private convertOrgModeTreeToCmTree(orgNode: OrgNode, input: string): Tree {
    const children = [orgNode.title, orgNode.section, ...orgNode.children].filter(isPresent);

    const nestedParsedTree = this.tryParseNestedCodeBlock(input, orgNode);
    if (nestedParsedTree) {
      return nestedParsedTree;
    }

    const nodeName = this.getCmNodeNameByOrgNode(orgNode);
    return new Tree(
      NodeType.define({
        id: getOrgNodeId(nodeName),
        name: nodeName,
        top: orgNode.is(OrgNodeType.Root),
        props: [orgTagsStyles, orgFoldProps, orgIndentProps],
      }),
      children.map((c) => this.convertOrgModeTreeToCmTree(c, input)),
      children.map((c) => c.start - orgNode.start),
      orgNode.length,
    );
  }

  private getCmNodeNameByOrgNode(orgNode: OrgNode): string {
    if (orgNode.is(OrgNodeType.Title) && orgNode.parent?.is(OrgNodeType.Headline)) {
      return `Headline-${orgNode.parent.level}`;
    }

    if (
      orgNode.is(OrgNodeType.Operator) &&
      orgNode.parent?.parent?.is(OrgNodeType.ListItem) &&
      orgNode?.parent.isNot(OrgNodeType.Section) &&
      (orgNode.value === '- ' || orgNode.value === '+ ')
    ) {
      return 'ListBullet';
    }

    if (orgNode.is(OrgNodeType.Text) && orgNode.parent?.is(OrgNodeType.TagList)) {
      return 'FileTag';
    }
    return orgNode.type;
  }

  private tryParseNestedCodeBlock(input: string, orgNode: OrgNode): Tree | null {
    const parent = orgNode.parent;
    if (!parent) return null;

    if (
      !orgNode.is(OrgNodeType.BlockBody) ||
      !parent.is(OrgNodeType.SrcBlock, OrgNodeType.HtmlBlock)
    ) {
      return null;
    }

    const language = parent.properties?.language?.toLowerCase();
    if (!language && !parent.is(OrgNodeType.HtmlBlock)) {
      return null;
    }

    const parserName = language ?? (parent.is(OrgNodeType.HtmlBlock) ? 'html' : null);
    if (!parserName) return null;

    const nestedParser = this.config?.wrap?.[parserName];
    if (!nestedParser) {
      return null;
    }

    return nestedParser.parse(input.slice(orgNode.start, orgNode.end));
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
