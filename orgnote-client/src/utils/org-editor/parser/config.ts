import type { Parser } from '@lezer/common';
import type { OrgNode } from 'orgnote-api/parser';

export interface OrgModeParserConfig {
  orgAstChanged?: (arg: OrgNode) => void;
  wrap?: {
    [langName: string]: Parser;
  };
}
