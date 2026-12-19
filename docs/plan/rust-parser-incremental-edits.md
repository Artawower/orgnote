# Reuse unchanged regions after edits (Rust parser M3)

**Status: PLANNED** — follow-up of [Replace org-mode-ast with the Rust parser](rust-parser-replacement.md), split out of its P6 to start after `feat/rust-parser` is deployed.

**Scope:** Rust parser (`orgnote-parser`) and the client editor adapter (`orgnote-client/src/utils/org-editor/parser/`).

## Starting point

The editor parse is cooperative, not incremental across edits. After every edit, CodeMirror starts a new parse of the whole note. That parse runs in resumable steps (parse slices, finalization passes, metadata and flat export, Org tree, syntax tree). The P5 target is a p95 step of 8 ms or less and no parser task of 50 ms or more on recorded devices. The session-only benchmark (`scripts/bench_vs_ts.mjs`, `session.advance()` alone) observed maxima below 9 ms in one run and 11.5 ms on `large-synthetic` in a later run. A separate Node editor-adapter probe on that note, including syntax-tree construction, observed a 1.8 ms step p95 and per-run maxima of 8.3–14.0 ms. These are desktop observations, not bounds. Device and paint checks are still open. The total work per edit grows with the note size: about 200 ms for an 818 KB synthetic note. CodeMirror passes reusable `TreeFragment`s to `createParse`, and the adapter ignores them today.

## Work

- Design restartable context checkpoints and dependency boundaries for headings, blocks, drawers, lists, configuration and metadata. Identify when a local edit must invalidate the remainder of the document. Examples: `#+TODO:` or `#+STARTUP:` configuration, an opened or closed block, or changed heading or list nesting.
- Choose one reuse mechanism:
  - Rust-owned reusable subtrees exposed through the adapter;
  - a Lezer fragment integration backed by equivalent parser state.

  Either way, reuse must account for shifted positions and changed context, not just unchanged text.
- Keep the existing session guarantees:
  - bounded steps;
  - release of abandoned sessions (idle eviction, editor close);
  - recovery after a WASM trap;
  - stop/resume semantics.
- Compare incremental results with a fresh full parse after generated edit sequences. Cover edits that open or close a block or change heading or list nesting.
- Measure with `orgnote-parser/scripts/bench_vs_ts.mjs` and the editor parse timings in the performance report, using the device procedure in the parent plan.

**Acceptance:** results equal a full parse after every tested edit. Representative local edits demonstrably reuse unchanged regions. Invalidation stays correct for edits with document-wide effects. Until then, the parser is described as cooperative, not incremental across edits.
