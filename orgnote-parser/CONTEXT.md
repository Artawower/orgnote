# orgnote-parser — Domain Glossary

## Core Terms

**Arena** — single `Vec<OrgNode>` holding all AST nodes. Nodes reference each other by `NodeId(usize)` index. Node 0 is always `Root`.

**NodeId** — `usize` index into the Arena. Replaces JS pointer/reference.

**OrgNode** — single AST node. Has `NodeType`, byte range (`start`/`end`), optional `value`, optional `children: Vec<NodeId>`, optional `parent: NodeId`, optional `title: NodeId`, optional `section: NodeId`.

**OrgParser** — the main WASM-exposed struct. Wraps `Arena` + `ParseContext` + `AstBuilder` + tokenizer. Parses cooperatively: `advance()` does a bounded amount of work per call. It is not incremental across edits: each edit parses the whole document again (reuse is tracked in OrgNote `docs/plan/rust-parser-incremental-edits.md`).

**ParseContext** — mutable parse state (nested lists, inside-headline flag, bracket stack, last section, block begin markers). Port of JS `AstContext`.

**AstBuilder** — builds the Arena during parse. Owns parent-matching logic. Port of JS `AstBuilder`.

**PartialParse** — CodeMirror 6 interface (`advance() → Tree | null`, `stopAt(pos)`, `parsedPos`). TypeScript adapter in `orgnote-client` wraps `OrgParser` to implement this interface.

**stop_at** — position, in UTF-16 code units like every public range, where the parser should stop (set by CodeMirror for viewport optimization). It is rounded on to the end of its line, so a stopped tree covers whole lines and at least the requested position; the earliest stop wins. A stop on the last line is dropped and the parse completes, so end-of-file handling and metadata still run. `stopped_at` reports the effective stop.

**finish_step** — one bounded step of finishing a session's tree once parsing stops: part of a finalization pass (link annotation runs in index chunks), part of the metadata walk (complete parses only), part of the flat export, or a chunk of headings serialized into the metadata export. `takeFlat` hands over the flat tree after the last step; `finishFlat` runs whatever steps are left at once.

**Body job** — the parse of a closed quote, verse or custom block's body. It runs inside later `advance()` calls within the same token budget: the nested parse first, then a graft into the arena that copies at most the budget in nodes per call.

**Flat tree** — the tree handed to JS as per-node columns in document order: type, range, parent and slot arrays; `valueText`/`valueEnds` and `extrasText`/`extrasEnds` as concatenated text with UTF-16 end offsets (`-1` for none); root metadata as `metaJson` with an empty `headings` list, filled from `headingsText`/`headingEnds`, one JSON object per heading. Each getter copies its whole column out of WASM at once (`OrgTreeBuilder` reads them all in its constructor); only node construction and the per-node and per-heading JSON decoding are then done in chunks, so no single large `JSON.parse` runs.

**Trap recovery** — the WASM build adds wasm-bindgen's reset function (`scripts/build-wasm.sh`). After a `WebAssembly.RuntimeError`, the `orgnote-api` facade replaces the instance; sessions from the old instance restart on the new one and never free into it.

**Paragraph** — NEW node type. Wraps consecutive non-structural content (Text, markup, links) within a Section or Root. Ends at blank line (`\n\n`) or structural element (Headline, List, SrcBlock, Table).

**StrikeThrough** — the Rust name of JS `Crossed`. Represents `+...+` markup. It still serializes as `crossed`, so the JS API keeps every TS node type name.

**withMetaInfo** — second pass over completed Arena that collects `MetaInfo` (id, title, tags, headings, images, connected notes) into Root node. Requires `is_done() == true`.

**withSuperficialInfo** — fast partial pass collecting only top-level keywords. Works on incomplete Arena.

**Unresolved** — parse-recovery node type. Unknown/incomplete token sequences become `Unresolved` so parser never panics. May appear in final tree for unclosed markup.

**to_sexp()** — S-expression pretty printer on Arena. Used for snapshot testing with `insta`.

**S-expression format**:
```
(root
  (headline :level 1
    (title (operator "* ") (text "Hello"))
    (section (paragraph (text "world")))))
```

## Node Categories

- **Structural**: Root, Headline, Section, Title, Paragraph
- **Inline markup**: Text, Bold, Italic, Underline, StrikeThrough, InlineCode, Verbatim, Entity, LatexFragment, LatexEnvironment
- **Structural tokens**: Operator, Indent, NewLine, Unresolved, Checkbox, HorizontalRule
- **Headlines**: TodoKeyword, Priority, TagList, Planning, PlanningKeyword, Date, DateRange, Clock, ClockKeyword, ClockDuration
- **Links**: Link, RawLink, LinkUrl, LinkName
- **Lists**: List, ListItem, ListTag, Progress
- **Keywords/Properties**: Keyword, Comment, FixedWidth, PropertyDrawer, Property, BlockProperty, InlineHtml
- **Blocks**: SrcBlock, QuoteBlock, VerseBlock, CustomBlock, ExampleBlock, HtmlBlock, ExportBlock, CommentBlock, BlockHeader, BlockBody, BlockFooter, SrcLanguage, HeaderArg. Quote, verse and custom block bodies hold parsed Org content (no paragraph wrappers); the other bodies are raw text.
- **Tables**: Table, TableRow, TableCell, TableDelimiter
