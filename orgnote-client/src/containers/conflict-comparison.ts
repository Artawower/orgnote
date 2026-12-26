import { Decoration, EditorView } from '@codemirror/view';
import DiffMatchPatch from 'diff-match-patch';
import { isSyncReviewText, type ConflictReview } from 'orgnote-api';

const normalized = (bytes?: Uint8Array) => new TextDecoder().decode(bytes).replace(/\r\n?/g, '\n');

const mark = (diff: [number, string][], side: number) => {
  let pos = 0;
  const changed = Decoration.mark({ class: 'difference' });
  const ranges = diff.flatMap(([kind, text]) => {
    if (kind === -side) return [];
    const start = pos;
    pos += text.length;
    return kind === side && pos > start ? [changed.range(start, pos)] : [];
  });
  return EditorView.decorations.of(Decoration.set(ranges));
};

export const compare = (review: ConflictReview) => {
  if (!review.text)
    return [review.local, review.remote].map((bytes) =>
      bytes && isSyncReviewText(review.path, bytes)
        ? { text: normalized(bytes), decorations: undefined }
        : undefined,
    );
  const local = normalized(review.local),
    remote = normalized(review.remote);
  const differ = new DiffMatchPatch();
  const diffBudgetSeconds = 0.04;
  differ.Diff_Timeout = diffBudgetSeconds;
  const diff = differ.diff_main(local, remote);
  return [
    { text: local, decorations: mark(diff, -1) },
    { text: remote, decorations: mark(diff, 1) },
  ];
};

export const encodeDraft = (text: string, original?: Uint8Array) => {
  const source = new TextDecoder().decode(original);
  const crlf = source.includes('\r\n') && !/(^|[^\r])\n/.test(source);
  return new TextEncoder().encode(crlf ? text.replace(/\r?\n/g, '\r\n') : text);
};
