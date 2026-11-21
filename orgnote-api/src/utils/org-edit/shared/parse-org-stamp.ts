import { parseOrgTimestamp } from '../../../parser';
import type { OrgPlanningDate } from '../types';

export const parseOrgPlanningDate = (
  raw: string | undefined
): OrgPlanningDate | undefined => {
  if (raw === undefined) return undefined;
  return parseOrgTimestamp(raw);
};
