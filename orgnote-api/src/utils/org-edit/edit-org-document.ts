import { parseOrg } from '../../parser';
import { createOrgDocument } from './document';
import type { OrgDocument } from './types';

export const selectOrgDocument = <T>(
  content: string,
  select: (doc: OrgDocument) => T
): T => {
  const root = parseOrg(content);
  return select(createOrgDocument(root));
};

export const editOrgDocument = (
  content: string,
  mutate: (doc: OrgDocument) => void
): string => {
  const root = parseOrg(content);
  mutate(createOrgDocument(root));
  return root.rawValue;
};
