import type { Extension } from '@codemirror/state';
import type { Parser } from '@lezer/common';
import type { OrgNode } from 'orgnote-api/parser';
import { orgMode } from '../parser';
import { recordParseTimings } from './parse-timings-report';

export interface OrgLanguageExtensionOptions {
  onAstChanged?: (node: OrgNode) => void;
  wrap?: Record<string, Parser>;
}

export const createOrgLanguageExtension = (opts: OrgLanguageExtensionOptions = {}): Extension =>
  orgMode({
    wrap: opts.wrap,
    orgAstChanged: opts.onAstChanged,
    onParseTimings: recordParseTimings,
  });
