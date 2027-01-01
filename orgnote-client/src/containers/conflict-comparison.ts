import { ChangeSet, Text, type EditorState, type Extension } from '@codemirror/state';
import { EditorView, type ViewUpdate } from '@codemirror/view';
import { Chunk, getChunks, getOriginalDoc, unifiedMergeView, updateOriginalDoc } from '@codemirror/merge';
import { isSyncReviewText } from 'orgnote-api';

const DIFF_CONFIG = { scanLimit: 500 };
const UNCHANGED_CONTEXT = { margin: 3, minSize: 4 };

type ChunkAction = 'accept' | 'reject';

export interface MergeOptions {
  original: string;
  editable: boolean;
  labels: Record<ChunkAction | 'scope', string>;
  locked: () => boolean;
  onChange: (view: EditorView, recount: boolean) => void;
}

export const decodeText = (bytes?: Uint8Array) =>
  new TextDecoder().decode(bytes).replace(/\r\n?/g, '\n');

export const isTextSide = (bytes?: Uint8Array): bytes is Uint8Array =>
  !!bytes && isSyncReviewText(bytes);

const chunkControl = (
  type: ChunkAction,
  action: (event: MouseEvent) => void,
  { labels, locked }: MergeOptions,
) => {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = type;
  button.textContent = labels[type];
  button.setAttribute('aria-label', `${labels.scope}: ${labels[type]}`);
  button.addEventListener('click', (event) => {
    if (!locked()) action(event);
  });
  if (type === 'reject') return button;
  const control = document.createElement('span');
  control.append(`${labels.scope}:`, button);
  return control;
};

const resolvesChunk = (update: ViewUpdate) =>
  update.transactions.some((tr) => tr.isUserEvent('accept') || tr.isUserEvent('revert'));

const changeTracker = (onChange: MergeOptions['onChange']) => {
  let first = true;
  return EditorView.updateListener.of((update) => {
    onChange(update.view, first || update.docChanged || resolvesChunk(update));
    first = false;
  });
};

export const mergeExtensions = (options: MergeOptions): Extension => [
  unifiedMergeView({
    original: options.original,
    gutter: false,
    mergeControls: options.editable && ((type, action) => chunkControl(type, action, options)),
    collapseUnchanged: UNCHANGED_CONTEXT,
    diffConfig: DIFF_CONFIG,
  }),
  changeTracker(options.onChange),
];

export const countChunks = (state: EditorState) => getChunks(state)?.chunks.length ?? 0;

const changedRanges = (base: Text, side: Text) =>
  Chunk.build(base, side, DIFF_CONFIG).map(({ fromB, toB }) => [fromB, toB] as const);

const touches = (from: number, to: number, ranges: (readonly [number, number])[]) =>
  ranges.some(([start, end]) => start <= to && from <= end);

// Touching ranges count as overlap, so edits next to each other stay for the user.
export const nonOverlapping = (state: EditorState, base: string) => {
  const ancestor = Text.of(base.split('\n'));
  const local = changedRanges(ancestor, state.doc);
  const remote = changedRanges(ancestor, getOriginalDoc(state));
  return (getChunks(state)?.chunks ?? []).flatMap((chunk) => {
    const mine = touches(chunk.fromB, chunk.toB, local);
    const theirs = touches(chunk.fromA, chunk.toA, remote);
    if (mine === theirs) return [];
    const action: ChunkAction = mine ? 'accept' : 'reject';
    return [{ chunk, action }];
  });
};

interface Span {
  from: number;
  to: number;
  text: Text;
}

// Mirrors acceptChunk/rejectChunk: chunk ends may point one past the last line.
const copySpan = (source: Span, target: Span) => {
  const end = Math.max(source.from, source.to - 1);
  const newline = source.from !== source.to && target.to <= target.text.length ? '\n' : '';
  const insert = source.text.sliceString(source.from, end) + newline;
  return { from: target.from, to: Math.min(target.text.length, target.to), insert };
};

const chunkSpans = (state: EditorState, { fromA, toA, fromB, toB }: Chunk) => ({
  server: { from: fromA, to: toA, text: getOriginalDoc(state) },
  local: { from: fromB, to: toB, text: state.doc },
});

// All decisions come from one snapshot: applying chunks one by one re-diffs and can merge them.
export const applyNonOverlapping = (view: EditorView, base: string) => {
  const { state } = view;
  const original = getOriginalDoc(state);
  const decisions = nonOverlapping(state, base).map(({ chunk, action }) => ({
    action,
    ...chunkSpans(state, chunk),
  }));
  const takeServer = decisions.filter(({ action }) => action === 'reject');
  const keepLocal = decisions.filter(({ action }) => action === 'accept');
  const kept = ChangeSet.of(
    keepLocal.map(({ local, server }) => copySpan(local, server)),
    original.length,
  );
  view.dispatch({
    changes: takeServer.map(({ local, server }) => copySpan(server, local)),
    effects: updateOriginalDoc.of({ doc: kept.apply(original), changes: kept }),
    userEvent: 'accept',
  });
};

export const encodeDraft = (text: string, original?: Uint8Array) => {
  const source = new TextDecoder().decode(original);
  const crlf = source.includes('\r\n') && !/(^|[^\r])\n/.test(source);
  return new TextEncoder().encode(crlf ? text.replace(/\r?\n/g, '\r\n') : text);
};

export const formatSize = (bytes: number) =>
  new Intl.NumberFormat(undefined, {
    style: 'unit',
    unit: 'kilobyte',
    maximumFractionDigits: 1,
  }).format(bytes / 1024);
