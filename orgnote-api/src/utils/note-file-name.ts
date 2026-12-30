export const MAX_FILE_BASE_NAME_BYTES = 200;

const INVALID_FILE_NAME_CHARS = new Set([...'\\/:*?"<>|']);
const LAST_CONTROL_CHAR_CODE = 0x1f;
const DELETE_CHAR_CODE = 0x7f;
const WINDOWS_RESERVED_NAME = /^(con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])$/i;
const NOTE_EXTENSION = /\.org(\.gpg)?$/;
const DEFAULT_NOTE_EXTENSION = '.org';
const RESERVED_NAME_SUFFIX = '_';
const SYNC_ARTIFACT_MARKER = /\.(?=sync-(conflict|stage|prior)-)/gi;

const encoder = new TextEncoder();

const byteLength = (text: string): number => encoder.encode(text).length;

const isUnsafeChar = (char: string): boolean => {
  const code = char.charCodeAt(0);
  return (
    INVALID_FILE_NAME_CHARS.has(char) ||
    code <= LAST_CONTROL_CHAR_CODE ||
    code === DELETE_CHAR_CODE
  );
};

const replaceUnsafeChars = (text: string): string =>
  Array.from(text)
    .map((char) => (isUnsafeChar(char) ? ' ' : char))
    .join('');

const truncateToBytes = (text: string, maxBytes: number): string => {
  const chars = Array.from(text);
  let usedBytes = 0;
  const overflowIndex = chars.findIndex(
    (char) => (usedBytes += byteLength(char)) > maxBytes
  );
  return overflowIndex === -1 ? text : chars.slice(0, overflowIndex).join('');
};

const trimEdges = (text: string): string =>
  text.replace(/^[\s.]+/, '').replace(/[\s.]+$/, '');

const avoidReservedName = (name: string): string => {
  const [stem = '', ...rest] = name.split('.');
  if (!WINDOWS_RESERVED_NAME.test(stem.trimEnd())) return name;
  return [`${stem.trimEnd()}${RESERVED_NAME_SUFFIX}`, ...rest].join('.');
};

export const toSafeFileBaseName = (title: string): string => {
  const cleaned = replaceUnsafeChars(title.normalize('NFC'))
    .replace(SYNC_ARTIFACT_MARKER, ' ')
    .replace(/\s+/g, ' ');
  const escaped = avoidReservedName(trimEdges(cleaned));
  return trimEdges(truncateToBytes(escaped, MAX_FILE_BASE_NAME_BYTES));
};

export const getNoteExtension = (path: string): string =>
  path.match(NOTE_EXTENSION)?.[0] ?? DEFAULT_NOTE_EXTENSION;

export const titleToNoteFileName = (
  title: string,
  extension = DEFAULT_NOTE_EXTENSION
): string | undefined => {
  const baseName = toSafeFileBaseName(title);
  return baseName ? `${baseName}${extension}` : undefined;
};

export const fileNameKey = (name: string): string =>
  name.normalize('NFC').toLowerCase();

const numberedBaseName = (baseName: string, index: number): string =>
  index ? `${baseName} ${index}` : baseName;

export const findAvailableBaseName = (
  baseName: string,
  extension: string,
  takenFileNames: string[]
): string => {
  const taken = new Set(takenFileNames.map(fileNameKey));
  const isTaken = (index: number): boolean =>
    taken.has(fileNameKey(`${numberedBaseName(baseName, index)}${extension}`));
  let index = 0;
  while (isTaken(index)) index++;
  return numberedBaseName(baseName, index);
};
