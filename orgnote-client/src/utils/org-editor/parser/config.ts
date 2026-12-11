import type { Parser } from '@lezer/common';
import type { OrgNode } from 'orgnote-api/parser';
import type { ParseTimings } from './parse-timings';

export interface OrgModeParserConfig {
  orgAstChanged?: (arg: OrgNode) => void;
  onParseTimings?: (timings: ParseTimings) => void;
  wrap?: {
    [langName: string]: Parser;
  };
}
