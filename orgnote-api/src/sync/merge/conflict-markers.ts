import { isMergeableFile } from '../types';

const startByte = '<'.charCodeAt(0);
const decoder = new TextDecoder();

export const hasConflictMarkers = (
  path: string,
  bytes: Uint8Array
): boolean => {
  if (
    !isMergeableFile(path, bytes.length) ||
    !bytes.includes(startByte) ||
    bytes.includes(0)
  )
    return false;
  return containsMarkerBlock(decoder.decode(bytes));
};

const containsMarkerBlock = (text: string): boolean => {
  if (!text.includes('<<<<<<<')) return false;
  let width = 0;
  let separated = false;
  for (const line of text.split(/\r?\n/)) {
    const start = /^<{7,}(?=\s|$)/.exec(line);
    if (start) {
      width = start[0].length;
      separated = false;
      continue;
    }
    if (!width) continue;
    if (line.length === width && /^=+$/.test(line)) separated = true;
    if (separated && /^>{7,}(?=\s|$)/.exec(line)?.[0].length === width)
      return true;
  }
  return false;
};
