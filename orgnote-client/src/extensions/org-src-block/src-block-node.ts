import type { OrgNode } from 'orgnote-api/parser';

const SRC_BLOCK_CONTENT_INDEX = 2;
const SRC_BLOCK_LANGUAGE_PARTS_COUNT = 2;
const UNKNOWN_SRC_BLOCK_LANGUAGE = 'source code';

const getSrcBlockLanguageParts = (node: OrgNode) => {
  return node.children?.[0]?.children?.[0]?.children;
};

export const getSrcBlockCode = (node: OrgNode): string => {
  return node.children?.[SRC_BLOCK_CONTENT_INDEX]?.rawValue ?? node.rawValue ?? '';
};

export const getSrcBlockLanguage = (node: OrgNode): string => {
  const languageParts = getSrcBlockLanguageParts(node);
  if (languageParts?.length !== SRC_BLOCK_LANGUAGE_PARTS_COUNT) {
    return UNKNOWN_SRC_BLOCK_LANGUAGE;
  }

  return languageParts.at(-1)?.rawValue.trim() ?? UNKNOWN_SRC_BLOCK_LANGUAGE;
};
