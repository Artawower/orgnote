import { parseOrg } from '../../parser';
import { textToUint8Array, uint8ArrayToText } from '../../utils/binary';
import { collectAllHeadlines } from '../../utils/org-edit/shared/find-headline-at';
import { to } from '../../utils/to-error';
import { MergeOutcome, type MergeInputs, type MergeResult } from '../types';
import { mergeText } from './text-merge';

const MAX_REORDER_BYTES = 32 * 1024;
const review = (): MergeResult => ({ outcome: MergeOutcome.Ambiguous });

const idLines = (text: string) =>
  Array.from(text.matchAll(/^[ \t]*:ID:([^\r\n]*)/gim), (match) =>
    match[1].trim()
  );

const indexHeadings = (text: string) => {
  if (!text.endsWith('\n')) return;
  const root = parseOrg(text);
  const headings = collectAllHeadlines(root);
  const ids = idLines(text);
  if (root.properties?.id && ids.shift() !== root.properties.id) return;
  if (!headings.length || headings.length !== ids.length) return;
  const sections = new Map<string, string>();
  const valid = headings.every(({ level, properties, start, end }, index) => {
    const id = properties?.id;
    if (level !== 1 || !id || id !== ids[index] || sections.has(id))
      return false;
    if (end !== (headings[index + 1]?.start ?? text.length)) return false;
    sections.set(id, text.slice(start, end));
    return true;
  });
  if (!valid) return;
  return { prefix: text.slice(0, headings[0].start), sections };
};

type Outline = NonNullable<ReturnType<typeof indexHeadings>>;

const sameOrder = (a: Outline, b: Outline) => {
  const ids = [...a.sections.keys()];
  return (
    ids.length === b.sections.size &&
    [...b.sections.keys()].every((id, index) => id === ids[index])
  );
};

const applyReorder = (base: Outline, moved: Outline, edited: Outline) => {
  if (!sameOrder(base, edited) || moved.sections.size !== base.sections.size)
    return review();
  const order = [...moved.sections.keys()];
  if (order.some((id) => moved.sections.get(id) !== base.sections.get(id)))
    return review();
  const merged =
    moved.prefix + order.map((id) => edited.sections.get(id)).join('');
  const verified = indexHeadings(merged);
  if (!verified || !sameOrder(moved, verified)) return review();
  return {
    outcome: MergeOutcome.Merged,
    mergedContent: textToUint8Array(merged),
  };
};

const mergeReorder = (original: string, left: string, right: string) => {
  const base = indexHeadings(original);
  const local = indexHeadings(left);
  const remote = indexHeadings(right);
  if (!base || !local || !remote) return review();
  if (base.prefix !== local.prefix || base.prefix !== remote.prefix)
    return review();
  return sameOrder(base, local)
    ? applyReorder(base, remote, local)
    : applyReorder(base, local, remote);
};

const hasDuplicateIds = (ids: string[]) =>
  new Set(ids.map((id) => id.toLowerCase())).size !== ids.length;

const headingLines = (text: string): string[] =>
  text.match(/^\*+[ \t].*$/gm) ?? [];

const preservesOrder = (original: string[], expanded: string[]) => {
  const matched = expanded.reduce(
    (i, value) => (value === original[i] ? i + 1 : i),
    0
  );
  return matched === original.length;
};

const canMergeHeadings = (base: string, local: string, remote: string) => {
  const original = headingLines(base);
  const left = headingLines(local);
  const right = headingLines(remote);
  if (left.length !== original.length || right.length !== original.length) {
    const additions = left.length > original.length ? left : right;
    const other = additions === left ? right : left;
    return additions.length > original.length &&
      preservesOrder(original, additions) &&
      original.length === other.length && preservesOrder(original, other);
  }
  const previous = new Set(original);
  return original.every((line, i) => {
    if (left[i] === line && right[i] === line) return true;
    if (left[i] !== line && right[i] !== line) return false;
    const changed = left[i] === line ? right[i] : left[i];
    return !previous.has(changed) && changed.search(/\s/) === line.search(/\s/);
  });
};

const addsIds = (base: string, expanded: string) => {
  const before = idLines(base);
  const after = idLines(expanded);
  return (
    after.length > before.length &&
    preservesOrder(before, after) &&
    preservesOrder(headingLines(base), headingLines(expanded))
  );
};

const mergeIdAddition = (
  inputs: MergeInputs,
  expanded: string,
  other: string
) => {
  const base = uint8ArrayToText(inputs.base);
  if (!canMergeHeadings(base, base, other)) return review();
  const merged = mergeText(inputs);
  if (!merged.mergedContent) return review();
  const result = uint8ArrayToText(merged.mergedContent);
  return idLines(result).join('\n') === idLines(expanded).join('\n')
    ? merged
    : review();
};

export const mergeOrg = (inputs: MergeInputs): MergeResult => {
  const base = uint8ArrayToText(inputs.base);
  const local = uint8ArrayToText(inputs.local);
  const remote = uint8ArrayToText(inputs.remote);
  if (base === local || base === remote || local === remote)
    return mergeText(inputs);
  const ids = [base, local, remote].map(idLines);
  if (ids.some(hasDuplicateIds)) return review();
  const [original, left, right] = ids.map((list) => list.join('\n'));
  if (original === left && original === right)
    return canMergeHeadings(base, local, remote) ? mergeText(inputs) : review();
  if (original === left && addsIds(base, remote))
    return mergeIdAddition(inputs, remote, local);
  if (original === right && addsIds(base, local))
    return mergeIdAddition(inputs, local, remote);
  if (Object.values(inputs).some((bytes) => bytes.length > MAX_REORDER_BYTES))
    return review();
  const result = to(mergeReorder)(base, local, remote);
  return result.isOk() ? result.value : review();
};
