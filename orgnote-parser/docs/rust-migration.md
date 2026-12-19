# Rust Migration Plan: org-mode-ast

**Status:** IN PROGRESS — superseded by OrgNote `docs/plan/rust-parser-replacement.md`  
**Created:** 2026-05-29  
**Updated:** 2026-12-19  
**Scope:** Full migration of TypeScript `org-mode-ast` to Rust, compiled to WASM

The phase plan below is the original migration history. The current state and the remaining work are tracked in the OrgNote plan: the facade, hydration and cooperative CodeMirror integration are done; publishing and the device and platform check remain. Reuse of unchanged regions after edits moved to OrgNote `docs/plan/rust-parser-incremental-edits.md`.

Parser-stage state at the end of the migration, checked by a live comparison against `org-mode-ast@0.13.6` (removed after the migration; it is in the version history, and its corpus stays in `tests/fixtures/corpus.json`):

- Blockers B1–B10 and TS parity items D1–D7 are resolved. B7/B8 are guarded by the lifecycle contract, B11 is the comparison driver itself.
- The corpus has 369 cases (TS spec inputs, plan blockers, synthetic coverage): 322 match TS, 47 differ only by recorded permanent deviations, 0 fail. No tracked open difference (E-item) remains.
- The permanent deviations T1–T21 follow Org Syntax where TS is wrong, each checked against Emacs `org-element` where behaviour was unclear, or are deliberate safety limits (T19). They are listed with reasons in `tests/compat/README.md`; the main ones are clean heading titles, Org list rules (tags, blank lines, indentation), timestamps (any-language day names, `H:MM`, time ranges), named LaTeX fragments and line breaks, `#+PROPERTY`, and the nesting cap (T19).
- Source fidelity: leaves tile the input exactly. A generated-document audit (10,000 documents, every prefix) finds no lost text and no panic.
- Robustness: headlines, lists and quote, verse and custom blocks nest at most 128 levels together, across block bodies (T19), so serialization, metadata and JS tree walkers cannot overflow the stack; before the cap about 1000 levels overflowed the WASM stack and corrupted the module. Unclosed blocks are decided up front, so many of them parse in linear time.


---

## Architecture Decisions (ADRs)

### ADR-1: Streaming via Lazy Iterator + PartialParse

**Decision:** Parser implements CodeMirror 6 `PartialParse` protocol.  
**Rationale:** CodeMirror calls `advance()` in small time-slices and `stopAt(pos)` for viewport optimization. Rust parser processes tokens per `advance()` call, stops when `parsed_pos >= stop_at`.  
**WASM surface:**

```rust
OrgParser::new(text: &str) -> OrgParser
OrgParser::advance(&mut self) -> bool   // false = not done
OrgParser::stop_at(&mut self, pos: usize)
OrgParser::parsed_pos(&self) -> usize
OrgParser::is_done(&self) -> bool
OrgParser::get_tree(&self) -> JsValue
```

TypeScript adapter (`orgnote-client`) wraps this into `PartialParse`.

### ADR-2: Arena allocator for AST

**Decision:** All nodes live in `Vec<OrgNode>`, referenced by `NodeId(usize)`.  
**Rationale:** No borrow-checker issues during tree mutation, no `Rc<RefCell<>>` overhead, trivial serialization, natural fit for WASM.  
**Output:** Same JSON shape as JS — `children`, `section`, `title` arrays with `{type, start, end, value, ...}`.

### ADR-3: withMetaInfo only on completed parse

**Decision:** `with_meta_info()` errors until the whole input is parsed; on a completed parse it finalizes first, so metadata always has final ranges. `finalize()` is idempotent and drops metadata computed before it. `with_superficial_info()` works on a partial tree.  
**Rationale:** Meta info requires the full document (#+TITLE, #+ID, headings below the viewport) and final heading ranges. The original precondition (`is_done()` only) returned unfinalized ranges (B7).

### ADR-4: S-expression snapshots as node method

**Decision:** `arena.to_sexp() -> String` method, used with `insta` for snapshot tests.  
**Format:**

```
(root
  (headline :level 1
    (title
      (operator "* ")
      (text "Hello"))
    (section
      (paragraph
        (text "world")))))
```

### ADR-5: Naming — minimal breaking changes

**Decision:** Only the Rust variant is renamed `Crossed → StrikeThrough`; it still serializes as `crossed`, and every TS `NodeType` keeps its wire name. All other names preserved (`Indent`, `Unresolved`, `Operator`, `BlockHeader/Body/Footer`). Rust-only types (`paragraph`, `lineBreak`, footnotes, `subscript`/`superscript` and others) are additive.  
**Rationale:** `orgnote-client` uses `NodeType` directly throughout; full rename = massive churn.

### ADR-6: Error recovery via Unresolved

**Decision:** Parser never panics. Unknown token sequences become `Unresolved` nodes.  
**Rationale:** Editor context — user types incomplete syntax in real-time.

---

## Complete NodeType Inventory

All types to declare **before any parsing implementation begins**.

### Structural (document skeleton)

| Rust name | JS name | Fields | Notes |
| --- | --- | --- | --- |
| `Root` | Root | children, properties | document root, `top=true` |
| `Headline` | Headline | title, section, level, properties | has_title + has_section |
| `Section` | Section | children | body under headline/listitem |
| `Title` | Title | children | headline/listitem title wrapper |
| `Paragraph` | *(new)* | children | **NEW** — plain text until blank line |

### Text & markup (inline)

| Rust name | JS name | Fields | Notes |
| --- | --- | --- | --- |
| `Text` | Text | value | plain text leaf |
| `Bold` | Bold | children | `*...*` |
| `Italic` | Italic | children | `/.../` |
| `Underline` | Underline | children | `_..._` |
| `StrikeThrough` | Crossed | children | `+...+` — **renamed** |
| `InlineCode` | InlineCode | children | `~...~` |
| `Verbatim` | Verbatim | children | `=...=` |
| `Entity` | Entity | value | `\alpha` etc |
| `LatexFragment` | LatexFragment | children | `$...$`, `$$...$$` |
| `LatexEnvironment` | LatexEnvironment | value | `\begin{...}...\end{...}` |

### Structure elements (leaves / structural tokens)

| Rust name | JS name | Fields | Notes |
| --- | --- | --- | --- |
| `Operator` | Operator | value | generic punctuation leaf |
| `Indent` | Indent | value | leading whitespace |
| `NewLine` | NewLine | value | `\n` leaf |
| `Unresolved` | Unresolved | value | parse-recovery artifact |
| `Checkbox` | Checkbox | value, checked | `[ ]` / `[x]` / `[-]` |
| `HorizontalRule` | HorizontalRule | value | `-----` |

### Headlines & planning

| Rust name | JS name | Fields | Notes |
| --- | --- | --- | --- |
| `TodoKeyword` | TodoKeyword | value | TODO/DONE/HOLD... |
| `Priority` | Priority | children | `[#A]` cookie |
| `TagList` | TagList | children | `:tag1:tag2:` wrapper |
| `Planning` | Planning | children | SCHEDULED/DEADLINE/CLOSED line |
| `PlanningKeyword` | PlanningKeyword | value | `SCHEDULED:` etc |
| `Date` | Date | children | `<2024-01-01>` |
| `DateRange` | DateRange | children | `<date1>--<date2>` |
| `Clock` | Clock | children | CLOCK entry |
| `ClockKeyword` | ClockKeyword | value | `CLOCK:` |
| `ClockDuration` | ClockDuration | children | `=>  1:30` |

### Links

| Rust name | JS name | Fields | Notes |
| --- | --- | --- | --- |
| `Link` | Link | children | `[[url][name]]` wrapper |
| `RawLink` | RawLink | value | bare URL |
| `LinkUrl` | LinkUrl | children | `[[url]]` part |
| `LinkName` | LinkName | children | `[name]` part |

### Lists

| Rust name | JS name | Fields | Notes |
| --- | --- | --- | --- |
| `List` | List | children, level, ordered | wrapper |
| `ListItem` | ListItem | title, section | has_title + has_section |
| `ListTag` | ListTag | value | `tag ::` separator |
| `Progress` | Progress | children | `[1/3]` statistics cookie |

### Keywords & properties

| Rust name | JS name | Fields | Notes |
| --- | --- | --- | --- |
| `Keyword` | Keyword | children | `#+KEY: value` |
| `Comment` | Comment | children | `# comment` |
| `FixedWidth` | FixedWidth | children | `: fixed-width line` |
| `PropertyDrawer` | PropertyDrawer | children | `:PROPERTIES:...:END:` |
| `Property` | Property | children | `:KEY: value` inside drawer |
| `BlockProperty` | BlockProperty | children, properties | src-block header arg |
| `InlineHtml` | InlineHtml | children | inline HTML marker |

### Blocks

| Rust name | JS name | Fields | Notes |
| --- | --- | --- | --- |
| `SrcBlock` | SrcBlock | children, properties | `#+begin_src` |
| `QuoteBlock` | QuoteBlock | children | `#+begin_quote` |
| `ExampleBlock` | ExampleBlock | children | `#+begin_example` |
| `HtmlBlock` | HtmlBlock | children | `#+begin_html` |
| `ExportBlock` | ExportBlock | children | `#+begin_export` |
| `CommentBlock` | CommentBlock | children | `#+begin_comment` |
| `BlockHeader` | BlockHeader | children | `#+begin_*` line |
| `BlockBody` | BlockBody | children | content between begin/end |
| `BlockFooter` | BlockFooter | children | `#+end_*` line |
| `SrcLanguage` | SrcLanguage | value | language identifier in block header |
| `HeaderArg` | HeaderArg | — | reserved, unused |

### Tables

| Rust name | JS name | Fields | Notes |
| --- | --- | --- | --- |
| `Table` | Table | children | wrapper |
| `TableRow` | TableRow | children | ` | cell | cell | ` |
| `TableCell` | TableCell | children | single cell content |
| `TableDelimiter` | TableDelimiter | value | ` | ---+--- | ` rule row |

---

## Token Types (Rust Tokenizer)

The existing Rust tokenizer produces low-level tokens. The parser consumes them without a separate tokenizer pass (iterative parsing).

Current `TokenKind` (already implemented):

```
Text, Whitespace, NewLine,
Star, Slash, Underscore, Equal, Tilde, Plus, Dash, Backslash,
Pipe, Hash, Colon, Dollar,
OpenBracket, CloseBracket, OpenParen, CloseParen,
OpenBrace, CloseBrace, AngleOpen, AngleClose,
At, Caret
```

**Missing tokens to add** (required by parser):

```
Tab               — \t (indent)
Dot               — . (ordered list: 1.)
Semicolon         — ; (not yet needed but common)
Bang              — ! (reserved)
QuestionMark      — ? (reserved)
NumberSign        — already Hash, alias
```

---

## Public WASM API (Final)

```rust
// src/lib.rs — WASM exports

#[wasm_bindgen]
pub struct OrgParser { ... }

#[wasm_bindgen]
impl OrgParser {
    #[wasm_bindgen(constructor)]
    pub fn new(text: &str) -> OrgParser;

    /// Process next N tokens. Returns false when not done.
    pub fn advance(&mut self) -> bool;

    /// Ask parser to stop at byte position (CodeMirror stopAt)
    pub fn stop_at(&mut self, pos: usize);

    /// Current parsed byte position
    pub fn parsed_pos(&self) -> usize;

    /// True when parsing is fully complete
    pub fn is_done(&self) -> bool;

    /// Get serialized AST as JS object (same shape as JS org-mode-ast)
    pub fn get_tree(&self) -> JsValue;

    /// Run withMetaInfo pass. Errors if !is_done()
    pub fn with_meta_info(&mut self) -> Result<(), JsValue>;

    /// Run withSuperficialInfo (top-level keywords only, works on partial tree)
    pub fn with_superficial_info(&mut self);

    /// S-expression string for debugging/snapshots
    pub fn to_sexp(&self) -> String;
}

// Convenience: parse full document at once (replaces JS parse())
#[wasm_bindgen]
pub fn parse(text: &str) -> JsValue;

// Convenience: parse + withMetaInfo at once
#[wasm_bindgen]
pub fn parse_with_meta(text: &str) -> JsValue;
```

---

## Implementation Phases

### Phase 0: Scaffolding & Tooling

**Goal:** project infrastructure before any parser logic  
**Acceptance criteria:**

- `cargo test` passes
- `just build-wasm` produces valid pkg/
- `just test-update-snapshots` works
- `arena.to_sexp()` works and used in all snapshot tests

**Tasks:**
0.1. Add `NodeType` enum with all ~55 types listed above  
0.2. Add `NodeField` struct with all fields (value, level, ordered, checked, properties, meta)  
0.3. Implement `Arena` struct + `NodeId` + `OrgNode`  
0.4. Implement `Arena::to_sexp() -> String` (S-expression pretty printer)  
0.5. Implement `Arena::to_js_value() -> JsValue` (serde JSON matching JS shape)  
0.6. Implement `OrgParser` WASM shell (constructor + advance noop + get_tree stub)  
0.7. Add `insta` snapshot helpers  
0.8. Add `just fmt`, `just lint`, `just test`, `just build-wasm` recipes  
0.9. Add `MetaInfo` struct (matching JS MetaInfo interface)  
0.10. Add `ParserConfig` struct (todoKeywords, imgExtensions, httpLinkRegexp)

---

### Phase 1: Core Parser Infrastructure

**Goal:** parser context + token consumption loop  
**Acceptance criteria:**

- Parser can consume all tokens without panicking
- Unknown tokens → `Unresolved` node
- `advance()` / `stop_at()` / `parsed_pos()` work correctly

**Tasks:**
1.1. `ParseContext` struct (mirrors JS `AstContext`):  

- `nested_lists: Vec<NodeId>`  
- `inside_headline: bool`  
- `inside_keyword: bool`  
- `last_section: Option<NodeId>`  
- `src_block_begin: Option<NodeId>`  
- `block_begin: Option<NodeId>`  
- `brackets_stack: Vec<NodeId>`  
- `stop_at: Option<usize>`  

1.2. `AstBuilder` struct (mirrors JS `AstBuilder`):  

- `arena: Arena`  
- `last_node: NodeId`  
- `last_pos: usize`  
- `find_parent_for_node(src, dst) -> NodeId` — all parent matchers  

1.3. Parent matcher chain (priority-ordered, mirrors JS `parentMatchers`):  

- `is_parent_already_exist`  
- `is_cell_src`  
- `is_part_of_section`  
- `is_part_of_table`  
- `is_property_drawer`  
- `is_cell_dst`  
- `is_inline_html`  
- `is_part_of_property_keyword`  
- `is_part_of_keyword`  
- `is_part_of_block_property`  
- `is_destination_root_node`  
- `is_property_key_val`  
- `is_comment_parent`  
- `is_not_list_indent_inside_section`  
- `is_keyword`  
- `is_node_after_list_with_same_level`  
- `is_inside_list`  
- `is_nested_headline`  
- `is_inside_list_item_title`  
- `is_common_destination_and_src_not_headline`  

1.4. Main parse loop: tokenizer → token → handler dispatch → `attach_to_tree`  
1.5. `stop_at` check after each token: if `parsed_pos >= stop_at` → break  
1.6. `handle_end_of_file()` cleanup  

---

### Phase 2: Headline & Section Parsing

**Goal:** parse headings with level, todo, priority, tags, planning  
**Acceptance criteria:** snapshots match for all headline variants

**Tasks:**
2.1. `handle_headline()` — detect `*` at line start, parse level  
2.2. `handle_todo_keyword()` — match configured todoKeywords  
2.3. `handle_priority()` — `[#A]` inside headline title  
2.4. `handle_tag_list()` — `:tag1:tag2:` at end of headline title  
2.5. `get_last_section_or_create()` — create Section under Headline on newline  
2.6. `handle_planning()` — `SCHEDULED:`, `DEADLINE:`, `CLOSED:` lines  
2.7. `handle_clock()` — `CLOCK:` lines with duration  
2.8. Snapshot tests: `h1.org`, `h2_nested.org`, `todo_priority_tags.org`, `planning.org`, `clock.org`

---

### Phase 3: Inline Markup (Paired Sequences)

**Goal:** bold, italic, underline, strike-through, code, verbatim, latex fragments  
**Acceptance criteria:** nested markup parses correctly; unclosed markup → Unresolved

**Tasks:**
3.1. `PairedSequencesHandler` port — brackets stack  
3.2. Open/close markup detection (context-aware: pre/post chars)  
3.3. `Bold` (`*`), `Italic` (`/`), `Underline` (`_`)  
3.4. `StrikeThrough` (`+`) — was `Crossed` in JS  
3.5. `InlineCode` (`~`), `Verbatim` (`=`)  
3.6. `LatexFragment` (`$...$`, `$$...$$`, `\(...\)`, `\[...\]`)  
3.7. `handle_end_of_line()` — unclosed markup → unwind to Unresolved  
3.8. Snapshot tests: nested markup, unclosed, edge cases

---

### Phase 4: Links, Dates, Checkboxes

**Goal:** `[[url][name]]`, `<date>`, `<date>--<date>`, `[ ]`, `[x]`, `[1/3]`

**Tasks:**
4.1. `Link` parser — `[[`, nested `LinkUrl` / `LinkName`  
4.2. `RawLink` — bare URL detection via httpLinkRegexp  
4.3. `Date` parser — `<YYYY-MM-DD ...>`, active/inactive  
4.4. `DateRange` — `<date1>--<date2>`  
4.5. `Checkbox` — `[ ]`, `[x]`, `[-]` inside list items  
4.6. `Progress` — `[1/3]` statistics cookie  
4.7. Snapshot tests: all link types, date formats, repeaters/warnings

---

### Phase 5: Lists

**Goal:** unordered (`-`, `+`), ordered (`1.`, `1)`), nested, with checkboxes, list tags  
**Complexity:** HIGH — mirrors most complex JS handler

**Tasks:**
5.1. `ListHandler` port — `nestedLists` stack  
5.2. List detection: `-`, `+`, `N.`, `N)` at correct indent  
5.3. `List` + `ListItem` with title + section  
5.4. Nested lists via indent level  
5.5. `ListTag` — `term :: definition`  
5.6. `checkListEnded()` — exit list on non-list content  
5.7. Snapshot tests: flat, nested, ordered, mixed, with checkboxes

---

### Phase 6: Source Blocks & Keywords

**Goal:** `#+begin_src`, `#+begin_quote`, all block variants, `#+KEY: value`  
**Complexity:** VERY HIGH — most state-heavy handler

**Tasks:**
6.1. `KeywordHandler` port — `#+` detection  
6.2. `BlockHandler` port — begin/end matching  
6.3. Block types: `SrcBlock`, `QuoteBlock`, `ExampleBlock`, `HtmlBlock`, `ExportBlock`, `CommentBlock`  
6.4. `BlockHeader` + `SrcLanguage` + `HeaderArg` parsing  
6.5. `BlockBody` — raw content preservation  
6.6. `BlockFooter` — `#+end_*`  
6.7. `Keyword` — `#+TITLE:`, `#+ID:`, `#+FILETAGS:` etc  
6.8. Snapshot tests: src blocks with language + args, quote, nested keywords

---

### Phase 7: Properties & Drawers

**Goal:** `:PROPERTIES:...:END:`, property key-value pairs  

**Tasks:**
7.1. `PropertiesHandler` port  
7.2. `:PROPERTIES:` / `:END:` detection  
7.3. `:KEY: value` pairs → `Property` nodes  
7.4. `PropertyDrawer` → `calculateNodeProperties()` → merge into Headline/Root properties  
7.5. Snapshot tests: drawer in headline, multiple properties

---

### Phase 8: Tables

**Goal:** org-mode tables with cells, rows, delimiter rows  

**Tasks:**
8.1. `TableHandler` port  
8.2. `|` row detection  
8.3. `TableRow` + `TableCell` splitting  
8.4. `TableDelimiter` — `|---+---|`  
8.5. Inline markup inside cells  
8.6. Snapshot tests: simple table, with delimiter, with markup in cells

---

### Phase 9: Remaining Elements

**Goal:** comments, horizontal rules, fixed-width, latex environments, inline HTML, colon handler  

**Tasks:**
9.1. `CommentHandler` — `# comment` lines  
9.2. `HorizontalRuleHandler` — `-----`  
9.3. `ColonHandler` — `: fixed-width`, tag operators  
9.4. `FixedWidth` lines  
9.5. `LatexEnvironmentHandler` — `\begin{...}...\end{...}`  
9.6. `InlineHtml` marker  
9.7. `Entity` — `\alpha`, `\beta` etc (entities const list)  
9.8. Snapshot tests for each

---

### Phase 10: Paragraph Node

**Goal:** wrap plain-text content in Paragraph nodes (new, no JS equivalent)

**Tasks:**
10.1. Post-processing pass OR inline detection during parse  
10.2. Rule: consecutive non-structural content inside Section/Root → Paragraph  
10.3. Paragraph ends at: blank line (`\n\n`), Headline, List, SrcBlock, Table, HorizontalRule  
10.4. Single lines also wrap in Paragraph  
10.5. Snapshot tests: single paragraph, multi-line, mixed content

---

### Phase 11: withMetaInfo Pass

**Goal:** port JS `withMetaInfo` and `withSuperficialInfo`

**Tasks:**
11.1. `MetaInfo` struct: `id, title, description, tags, file_tags, headings, images, connected_notes, category, preview_img`  
11.2. `collect_from_keywords()` — `#+TITLE:`, `#+ID:`, `#+FILETAGS:`, etc  
11.3. `collect_from_properties()` — from PropertyDrawer  
11.4. `collect_images()` — Link nodes with image extension  
11.5. `collect_headings()` — Headline nodes → `Heading` structs with planning/clocks  
11.6. `collect_connected_notes()` — `id:` links  
11.7. `with_superficial_info()` — only top-level keywords (stop at first non-Root-child)  
11.8. `with_meta_info()` — full pass, errors if `!is_done()`  
11.9. `parse_org_timestamp()` — port JS timestamp parser  
11.10. Snapshot tests: full meta extraction

---

### Phase 12: WASM Integration & TS Compatibility

**Goal:** drop-in replacement for JS `org-mode-ast` from TypeScript perspective

**Tasks:**
12.1. Verify JSON output shape matches JS exactly for all NodeTypes  
12.2. Port `getDiff()` — `findOrgNodesDiff()` in Rust  
12.3. Add `walkTree()` WASM export (callback-based or returns flat list)  
12.4. TypeScript type declarations (`*.d.ts`) matching JS `OrgNode`, `MetaInfo`, `NodeType`  
12.5. Update `orgnote-client` OrgNodeParser to use Rust WASM parser  
12.6. Benchmark: parse 1000-line org file, compare JS vs Rust  
12.7. Integration tests: run existing JS spec inputs through Rust parser, compare output

---

### Phase 13: Snapshot Test Suite (Golden Files)

**Goal:** comprehensive snapshot coverage before declaring done

**Snapshot files to create** (`.org` fixtures + `.snap` expectations):

```
tests/fixtures/
  headlines/
    basic.org           — * H1, ** H2, *** H3
    todo_keywords.org   — TODO/DONE/HOLD/CANCELED
    priority.org        — [#A] [#B]
    tags.org            — :tag1:tag2:
    planning.org        — SCHEDULED/DEADLINE/CLOSED
    clock.org           — CLOCK entries
  markup/
    bold.org
    italic.org
    underline.org
    strikethrough.org   — (was crossed)
    inline_code.org
    verbatim.org
    nested.org          — *bold /italic/* nested
    unclosed.org        — *unclosed → Unresolved
  links/
    internal.org        — [[id:xxx][name]]
    external.org        — [[https://...]]
    raw.org             — bare URLs
    image.org           — [[./img.png]]
  lists/
    unordered.org
    ordered.org
    nested.org
    checkbox.org
    list_tag.org
    mixed.org
  blocks/
    src_python.org
    src_with_args.org
    quote.org
    example.org
    comment_block.org
  tables/
    basic.org
    with_delimiter.org
    markup_in_cells.org
  properties/
    drawer.org
    keyword_property.org
  paragraphs/            — NEW (Paragraph node)
    single_line.org
    multi_line.org
    after_headline.org
    blank_line_sep.org
  dates/
    active.org
    inactive.org
    range.org
    with_time.org
    with_repeater.org
  complex/
    full_note.org        — real-world org-roam note
    nested_lists_in_headline.org
    table_in_src_block.org  — edge case
```

---

## File Structure (Target)

```
orgnote-parser/
  src/
    lib.rs              — WASM exports
    main.rs             — CLI debug entry
    types/
      mod.rs
      node_type.rs      — NodeType enum (all ~55 types)
      node.rs           — OrgNode struct
      arena.rs          — Arena + NodeId
      meta_info.rs      — MetaInfo struct
      config.rs         — ParserConfig
    tokenizer/
      mod.rs
      token.rs          — TokenKind + Token (existing, extend)
      tokenizer.rs      — Tokenizer iterator (existing, extend)
    parser/
      mod.rs
      parser.rs         — main Parser struct + advance() loop
      context.rs        — ParseContext (AstContext port)
      builder.rs        — AstBuilder (parent matching)
      handlers/
        mod.rs
        headline.rs
        markup.rs       — paired sequences
        list.rs
        block.rs
        keyword.rs
        planning.rs
        clock.rs
        table.rs
        properties.rs
        comment.rs
        horizontal_rule.rs
        colon.rs
        latex_env.rs
        link.rs
        date.rs
    tree_walker/
      mod.rs
      walk.rs           — walkTree
      meta_info.rs      — withMetaInfo pass
      superficial.rs    — withSuperficialInfo
      diff.rs           — getDiff
    tools/
      mod.rs
      sexp.rs           — to_sexp() S-expression printer
      json.rs           — to_js_value() serializer
      timestamp.rs      — parseOrgTimestamp port
      entities.rs       — org entity constants
  tests/
    tokenizer.rs        — existing
    simple_text_tokenizer.rs — existing
    snapshots/          — insta .snap files
  docs/
    plans/
      rust-migration.md — this file
  Justfile
  Cargo.toml
```

---

## Cargo.toml Dependencies (Target)

```toml
[dependencies]
serde = { version = "1", features = ["derive"] }
serde-wasm-bindgen = "0.6"
serde_json = "1"
tsify-next = "0.5"
wasm-bindgen = "0.2"
regex = "1"          # for httpLinkRegexp, list operator detection

[dev-dependencies]
insta = { version = "1", features = ["yaml"] }
```

---

## Key Invariants (Never Break)

1. **Parser never panics** — unknown input → text or `Unresolved` node
2. **JSON output shape** — matches JS `OrgNode.toJson()`, except the recorded deviations T1–T20 and the approved `paragraph` wrapper
3. **Source fidelity** — leaves tile the input exactly, so unedited text can be rebuilt from the tree
4. **`stop_at` is respected** — `advance()` stops at the end of the line holding `stop_at`, so the tree covers whole lines; a stop on the last line lets the parse complete. Stopped and resumed parses equal a full parse
5. **`with_meta_info()` requires a completed parse** — it finalizes first, otherwise returns `Err`
6. **Bounded nesting** — headlines, lists and blocks with Org content nest at most `MAX_NESTING_DEPTH` (128) levels, across block bodies
7. **`Unresolved` nodes** — always temporary, may appear in final tree only if unclosed markup
8. **Arena node 0 is always Root** — invariant for all serialization

---

## Complexity Rating

| Phase | Complexity | Blocker | Estimated effort |
| --- | --- | --- | --- |
| 0 Scaffolding | Low | — | 1 day |
| 1 Core infra | High | Phase 0 | 3 days |
| 2 Headlines | Medium | Phase 1 | 2 days |
| 3 Markup | Very High | Phase 1 | 3 days |
| 4 Links/Dates | High | Phase 3 | 2 days |
| 5 Lists | Very High | Phase 1 | 3 days |
| 6 Blocks/Keywords | Very High | Phase 1 | 3 days |
| 7 Properties | High | Phase 6 | 1 day |
| 8 Tables | High | Phase 1 | 2 days |
| 9 Remaining | Medium | Phase 1 | 2 days |
| 10 Paragraph | Medium | Phase 9 | 1 day |
| 11 withMetaInfo | Medium | Phase 10 | 2 days |
| 12 WASM/TS compat | High | Phase 11 | 2 days |
| 13 Snapshots | Low | Phase 12 | 2 days |
| **Total** | | | **~29 days** |

---

## Start Here (Phase 0 Checklist)

Before writing any parser logic, these must exist and compile:

- [ ] `NodeType` enum — all 55+ types
- [ ] `OrgNode` struct with all optional fields
- [ ] `Arena` struct + `NodeId` newtype
- [ ] `arena.to_sexp()` — working pretty printer
- [ ] `arena.to_js_value()` — JSON serializer matching JS shape  
- [ ] `MetaInfo` struct
- [ ] `ParserConfig` struct with defaults
- [ ] `OrgParser` WASM shell (stubs only)
- [ ] At least one snapshot test passing with `to_sexp()`
- [ ] `just build-wasm` succeeds
