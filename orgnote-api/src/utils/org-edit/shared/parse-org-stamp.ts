import { parseOrgTimestamp } from '../../../parser';
import type { OrgPlanningDate } from '../types';

const DATE_RANGE = /^([<[][^>\]]*[>\]])--([<[][^>\]]*[>\]])$/;

export const parseOrgPlanningDate = (
  raw: string | undefined
): OrgPlanningDate | undefined => {
  if (raw === undefined) return undefined;
  const range = DATE_RANGE.exec(raw.trim());
  if (!range) return parseOrgTimestamp(raw);
  const start = parseOrgTimestamp(range[1]!);
  const end = parseOrgTimestamp(range[2]!);
  return start && end ? { ...start, to: end.date } : start;
};
