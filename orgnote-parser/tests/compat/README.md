# Live compatibility comparison

`scripts/validate_complex.mjs` parses every case in `corpus.json` with both engines and reports exact differences:

- **Baseline:** `org-mode-ast` pinned in `scripts/compat/package-lock.json` (currently `0.13.6`, published from `org-mode-ast` commit `900b772b`). It is installed from npm, so no sibling checkout is required.
- **Candidate:** the wasm-pack `nodejs` output in `pkg/`, or the directory in `ORGNOTE_PARSER_PKG`.

```sh
./scripts/build-wasm.sh nodejs
npm ci --prefix scripts/compat
node scripts/validate_complex.mjs            # add --verbose to print known differences
```

## What is checked

| Check | Scope |
| --- | --- |
| Tree comparison | `withMetaInfo(parse(text)).toJson()` against `parse_with_meta(text)`: type, range, `value`, `properties`, per-node and document `meta`, `title`, `section`, children. Siblings align by index; the first structural mismatch in a children list is reported once, with fingerprints of the unaligned remainder. |
| Source fidelity | Rust only: leaves must tile the source exactly, so unedited text can be rebuilt from the tree. |
| Lifecycle contract | Rust only: `with_meta_info()` before `finalize()` must equal full metadata or throw; the finalized session tree must equal `parse()`; `walk_tree_flat()` must visit each node once. |
| Rust expectations | `expectRust` paths on the raw Rust tree, for behavior the TS baseline cannot judge (Paragraph boundaries, TS bugs, decided output). `null` expects an absent field. A TS field difference (`value`, `properties`, `meta`) at or below an `expectRust` path is dropped: there the expectation is the oracle. Structural mismatch records are never dropped, because their fingerprints guard the following siblings. Paths match literally, so overrides work for document metadata and nodes outside Paragraph wrappers. |
| Timestamps | `parseOrgTimestamp` against `parse_org_timestamp` for `kind: "timestamp"` cases. |

## Approved normalizations

Only these differences are normalized away, in `scripts/compat/normalize.mjs`:

| Normalization | Reason |
| --- | --- |
| Rust `paragraph` nodes are replaced by their children | Paragraph is a new wrapper; its boundaries are checked with `expectRust`. |
| Rust-only `level`, `ordered`, `checked` fields are ignored | New optional fields with no TS counterpart. |
| Missing, `""` and `{}` values are equal | TS `toJson()` omits falsy fields; Rust omits `None`. |
| Listed Rust-only `properties` keys are removed | Additive: `key`/`value` on `property`, `name` on `propertyDrawer` and `drawer`. Removed before diffing and fingerprinting; any other key is compared. |

Approved decisions are applied to the TS tree before comparison, in `scripts/compat/ts-rules.mjs`, so Rust is still compared against the decided output:

| Decision | Applied to TS |
| --- | --- |
| Clean heading title | `meta.headings[].title` is recomputed from the TS headline: title text without operators, newlines, indents, TODO keyword, priority, statistics cookie and tags (sub/superscripts keep their source), trimmed. |
| Trimmed owner properties | `properties` of `root` and `headline` get trimmed keys and values. |
| Trimmed metadata values | String values in document `meta` are trimmed. |

Everything else is a difference, including wire names and token boundaries.

## Expected output

The default oracle is TS parity at the DTO level. The API facade hydrates the TS `OrgNode` contract (plan option A), and consumers depend on its node shape. For example, `orgnote-api` `org-edit/features/logbook.ts` and `properties.ts` find drawer markers as `property` nodes by `rawValue`. Explicit expectations replace TS only where TS cannot judge or is wrong.

| Blocker | Expected output | Encoded as |
| --- | --- | --- |
| B1 | No trap; TS parity for the tree; `parse_org_timestamp("<2026-11-12 Thu +1д>")` returns `null` like TS | Comparison |
| B2 | Drawer markers and entries are `property` nodes with text leaves, as in TS; source is lossless. Drawer properties on the owner use trimmed keys (`{id: "abc"}`), not the TS key `"id "` | Comparison, fidelity, `expectRust` |
| B3 | Sentence punctuation after a plain link stays in the tree as text: `rawLink` `…/path` + `text` `.` | Fidelity, T2 |
| B4 | Indented drawers set `meta.id`; CLOCK in LOGBOOK has `date`/`to`; TS structure | Comparison |
| B5 | `:a:b:` is a tag list; repeated FILETAGS accumulate | Comparison |
| B6 | Links carry per-node `meta.linkType` | Comparison |
| B7 | `with_meta_info()` before `finalize()` equals the final metadata or throws | Lifecycle contract |
| B8 | `walk_tree_flat()` visits title, section, children of each node once, in that order | Lifecycle contract |
| B9 | Planning keyword without its own date gets no date | Comparison |
| B10 | A whitespace-only line ends a Paragraph | `expectRust` |
| B11 | Live comparison without tolerances | This driver |

## Difference decisions

| Area | Decision |
| --- | --- |
| Paragraph | Approved new wrapper. Boundaries are checked with `expectRust`. |
| New constructs | Approved only where TS produced plain text for the same range. A new node that replaces a TS structure consumers read, such as `drawer` for LOGBOOK, is not approved (B4). |
| Lists | Items at one indentation form one list whatever their bullets, as in TS (Org lists are structured by indentation). |
| Drawers | As in TS: every line-start `:NAME:` line (also indented and in list items) is a `property` node with text leaves `":NAME: "` and the raw value. Only a closed `:PROPERTIES:` … `:END:` in root or a headline section is wrapped in `propertyDrawer`; it does not span headlines. Other drawers have no wrapper, so their bodies (CLOCK, lists) parse as regular content. `:NAME+:` is text, as in TS. Owner `properties` use lowercase keys and trimmed values. |
| Wire names | No renames. Every TS `NodeType` keeps its string (`StrikeThrough` stays `crossed`). |
| Optional fields | Rust-only `level`/`ordered`/`checked` and the listed property keys are additive. Everything TS provides must match. |
| Heading titles | `meta.headings[].title` is the title text without stars, TODO keyword, priority, statistics cookie, tags, markup operators and trailing whitespace or `\r`. It deliberately differs from TS, which keeps keyword, priority and tag text. No client code reads this field today. Encoded per case with `expectRust`. |
| TS bugs | Rust expectations replace TS: CRLF titles, `"id "` property keys, `meta: {"": ""}` for LaTeX fragments, `#+PROPERTY` names and values (T14). |
| TS parity items | Resolved: heading priority after TODO, nested and LaTeX markup, src block headers (`language`, `blockProperty` header arguments, indented blocks), keyword/comment token boundaries, list items and checkboxes, timestamp results without positions, list tag shape (`listTag` text, `::` operator). |

## Known differences ledger

`known-differences.json` records, per case, the exact difference list and the ids that track it. The run fails when a case:

- differs without a ledger entry (`unrecorded`), or its differences changed (`changed`);
- has an entry but now matches (`stale`): delete the entry and close the tracked item if it is resolved;
- is tagged `untriaged`.

`--update` rewrites the ledger from the current results, keeps existing tracking ids and tags new entries `untriaged`. Replace `untriaged` with tracking ids before committing.

| Id | Tracked difference |
| --- | --- |
| B1–B10 | Blockers in OrgNote `docs/plan/rust-parser-replacement.md`; all resolved. B7 and B8 are guarded by the lifecycle contract. |
| T1 | Permanent, intentional structural deviation from a TS bug. Per Org Syntax §4.3.10 a node property is `:NAME: VALUE` with VALUE a string, so `:header-args: :tangle no` is one `property` with value `:tangle no` (Babel interprets it later). TS keeps the text but splits the value into a sibling `blockProperty`, so owner `properties` and `meta` miss it. |
| T2 | Permanent, intentional structural deviation from TS: sentence punctuation after a plain link is not part of it (Org Syntax §5.10.2 shows `https://orgmode.org.` with the `.` outside the link), so `https://example.invalid/path.` is `rawLink` `https://example.invalid/path` + `text` `.`; TS includes the `.`. Rust trims only trailing `.,;!?`; it does not implement the full Org plain-link rules (trailing `/`, balanced parentheses). |
| T3 | Permanent, per Org Syntax §4.2.6 (Emacs agrees): a tab after a list bullet starts an item (`-\titem`); TS makes it text. The operator keeps the real separator. |
| T4 | Permanent, per Org Syntax §5.3 (Emacs agrees): an export snippet value may contain a newline; TS splits it into text. |
| T5 | Permanent, per Org Syntax: a horizontal rule may have trailing whitespace, kept in its range and value; TS makes `-----  ` text. |
| T6 | Permanent: a subscript right after a table cell separator (`\|`) is a subscript (the preceding character is not whitespace); TS keeps `_c` as text. |
| T7 | Permanent, per Org Syntax §5.7: `\(…\)` and `\[…\]` are LaTeX fragments and `$…$` follows the border rules (no fragment in `$5 and $6`); TS makes `\(x` and `\)` keywords and accepts `$5 and $`. |
| T8 | Permanent, per Org: `[50%]` is a statistics cookie, split like `[1/3]` (`[`, `50`, `%`, `]`); TS keeps it as text. No corpus case. |
| T9 | Permanent, per Org: tag names use letters, digits, `_@#%` and the list is the last word of the title; TS also accepts `?` and spaces (`:not_tag: not_tag2:`). |
| T10 | Permanent, per Org: `_x` after a word character in a headline title is a subscript; TS keeps it as text. Clean titles keep its source text. |
| T11 | Permanent, per Org: a comment block body is raw text; TS parses markup and indents in it. |
| T12 | Permanent: a verbatim block body is raw text, so the newline before the footer follows the footer rule; TS keeps it in the body when the last body line looks like a list item (`- b`) or starts with `*` (`*/`). Only a real headline (stars, then a space) ends an unclosed block. |
| T13 | Permanent, per Org: a `#+` line without `:` is no keyword and gives no metadata; TS adds the key minus its last character (`begin_sr`). |
| T14 | Permanent, per the Org manual (Property Syntax) and Org Syntax keywords: the value of `#+PROPERTY: NAME VALUE` is one string. It keeps a single text leaf, sets `NAME` (the first word) to `VALUE` (the rest, trimmed) on the nearest headline or the root, and `meta.property` is the whole value. TS splits a `:`-led value into a `blockProperty`, attaches the following lines to the keyword, takes the key `NAME VALUE` when the value has no `:` part, and fills `meta.property` from its last child. |
| T15 | Permanent, per Org Syntax (Emacs agrees): a list tag ends at the last `::` of the item's first line that has whitespace before it and whitespace or the line end after it. The name before it is not blank, and only an item with an unordered bullet of its own has a tag. As in TS, the text before it is the `listTag` and `::` is an `operator`. TS tags at every `::` (`x :: y :: z` gives two tags), ignores `::` at the line end, tags ordered items, accepts a blank name (`-   :: v`) and turns the bullet into a tag in `- :: v`. |
| T16 | Permanent, per Org Syntax §5.7 and §5.9 (Emacs agrees): `\\` before the line end is a `lineBreak`, and `\NAME` (ASCII letters, no entity name, optional `*`, then any `[…]`/`{…}` groups on the line) is a `latexFragment` whose `value` is the whole fragment, with one text leaf. So an inline or unclosed `\begin{align*}` and a bare `\end` are fragments; a closed `\begin{…}` … `\end{…}` at line start stays a `latexEnvironment`. TS keeps all of these as text. |
| T17 | Permanent, per Org Syntax (Emacs agrees): after one blank line (spaces and tabs only count as blank), a line indented deeper than an open item's bullet (columns with tab stops of 8) continues that item, closes the lists nested deeper and keeps the blank line in the item's section; a second blank line or a shallower line ends the lists. TS never continues an item after a blank line, except in one case where it moves the line into an earlier item with broken ranges. |
| T18 | Permanent, per Org Syntax (Emacs agrees): a timestamp is `DATE DAYNAME? TIME? MARK*` in `<…>` or `[…]`. The day name is optional and may be in any language (no digits, whitespace or `+-]>`), so Emacs dates written in another locale (`Вт`, `jeu.`) keep their metadata. A time is `H:MM` or `HH:MM` (normalized to `HH:MM`), and `H:MM-H:MM` is a time range whose end is `to`, as for date ranges. The tree, heading planning, clocks and `parse_org_timestamp` share this rule. TS only accepts English day names and two-digit hours, rejects time ranges, and reads a CLOCK range it cannot parse with its end as start. Other text before the closing bracket stays text in both. |
| T19 | Permanent, for safety: headlines, lists and quote, verse and custom blocks together nest at most 128 levels deep (`MAX_NESTING_DEPTH`), across block bodies; headlines stop at 127, so a list always fits in their section. A deeper headline or list item becomes a sibling of the deepest allowed one, and a block past the cap keeps its body as text; text, ranges and `level` are unchanged. This bounds recursion in serialization, metadata and the JS tree walkers: without it, about 1000 nested levels overflowed the WASM stack and corrupted its memory, so every later call failed. TS nests without a limit and throws at about 3000 levels. |
| T20 | Permanent, per Org Syntax (Emacs agrees): a non-bullet line belongs to the deepest open item whose bullet is less indented (columns with tab stops of 8) and closes the lists nested deeper; a line not deeper than any bullet ends the lists. The same rule decides after a blank line (T17). Lines inside a block body never end a list: the block is one element of its item. TS puts every indented line into the deepest item. |
| T21 | Permanent: verse and center blocks have a node type (`verseBlock`, and `customBlock` like any other unknown name); TS gives them none (`type` is `undefined`). As in TS, quote, verse and custom block bodies hold parsed Org content without paragraph wrappers, and the other blocks keep raw text. |

## Corpus rules

- Synthetic text only. Every case has `provenance`: a TS spec, a plan blocker or `synthetic coverage case`.
- `tsspec-*` cases are the `orgDoc` inputs of the `org-mode-ast@0.13.6` spec files (skipped `xit` tests and duplicates dropped), extracted once from the sibling checkout and committed here.
- Inputs that contain real notes are excluded: "Complex sample of real org node data", "Should parse complext org node with scss description", "Should collect filetags from complex example" and the inputs with the `tmp_bucket` and `kitty-auto-dark-mode` notes.
- A case's `id` is stable; ledger entries refer to it.
