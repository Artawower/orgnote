import {
  parse,
  parse_flat,
  parse_flat_with_meta,
  parse_org_timestamp,
  parse_with_meta,
} from 'orgnote-parser';
import { buildOrgTree } from './model/build-tree';
import type { OrgNode } from './model/org-node';
import type { ParsedOrgTimestamp, RawOrgNode } from 'orgnote-parser';
import { assertParserReady } from './runtime';

export { initParser, initParserSync, isParserReady } from './runtime';
export { ParserNotReadyError } from './parser-not-ready-error';
export { createParseSession } from './session';
export type { OrgParseSession } from './session';
export type {
  ClockEntry,
  Heading,
  MetaInfo,
  OrgDate,
  OrgRepeater,
  ParsedOrgTimestamp,
  RawOrgNode,
  RepeaterType,
  TimeUnit,
} from 'orgnote-parser';
export * from './model';

/** Parse Org text into the raw Rust tree. */
export const parseOrgTree = (text: string): RawOrgNode => {
  assertParserReady();
  return parse(text);
};

/** Parse Org text into the raw Rust tree with document metadata on the root. */
export const parseOrgTreeWithMeta = (text: string): RawOrgNode => {
  assertParserReady();
  return parse_with_meta(text);
};

/** Parse one Org timestamp such as `<2026-01-10 Sat 10:00-11:30 +1w>`. */
export const parseOrgTimestamp = (
  raw: string
): ParsedOrgTimestamp | undefined => {
  assertParserReady();
  return parse_org_timestamp(raw) ?? undefined;
};

/** Parse Org text into the node tree. */
export const parseOrg = (text: string): OrgNode => {
  assertParserReady();
  return buildOrgTree(parse_flat(text));
};

/** Parse Org text into the node tree with document metadata on `root.meta`. */
export const parseOrgWithMeta = (text: string): OrgNode => {
  assertParserReady();
  return buildOrgTree(parse_flat_with_meta(text));
};
