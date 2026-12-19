import { parse_flat, parse_flat_with_meta, parse_org_timestamp } from 'orgnote-parser';
import { buildOrgTree } from './model/build-tree';
import type { OrgNode } from './model/org-node';
import type { ParsedOrgTimestamp } from 'orgnote-parser';
import { callParser } from './runtime';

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
  RepeaterType,
  TimeUnit,
} from 'orgnote-parser';
export * from './model';

export const parseOrgTimestamp = (raw: string): ParsedOrgTimestamp | undefined =>
  callParser(() => parse_org_timestamp(raw) ?? undefined);

export const parseOrg = (text: string): OrgNode => callParser(() => buildOrgTree(parse_flat(text)));

export const parseOrgWithMeta = (text: string): OrgNode =>
  callParser(() => buildOrgTree(parse_flat_with_meta(text)));
