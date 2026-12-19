export const EditorNodeName = {
  FileTag: 'FileTag',
  ListBullet: 'ListBullet',
  ProgressMark: 'ProgressMark',
} as const;

export const MAX_HEADLINE_NAME_LEVEL = 127;
const STYLED_HEADLINE_LEVELS = 12;

const HEADLINE_NODE_PREFIX = 'Headline-';

export const headlineNodeName = (level: number): string => `${HEADLINE_NODE_PREFIX}${level}`;

export const isHeadlineNodeName = (name: string): boolean => name.startsWith(HEADLINE_NODE_PREFIX);

const headlineNodeNames = (count: number): string[] =>
  Array.from({ length: count }, (_, index) => headlineNodeName(index + 1));

export const cmNodes = [
  EditorNodeName.FileTag,
  EditorNodeName.ListBullet,
  ...headlineNodeNames(STYLED_HEADLINE_LEVELS),
];

export const EDITOR_NODE_NAMES = [
  ...Object.values(EditorNodeName),
  ...headlineNodeNames(MAX_HEADLINE_NAME_LEVEL),
];
