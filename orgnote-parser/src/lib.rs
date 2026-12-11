pub mod diff;
pub mod meta;
pub mod parser;
pub mod tokenizer;
pub mod tools;
pub mod types;

use parser::parser::Parser as OrgParserInner;
use serde::Serialize;
use tools::position::PositionMap;
use types::config::ParserConfig;
use wasm_bindgen::{JsCast, prelude::*};

const TOKENS_PER_ADVANCE: usize = 256;
const FLATTEN_NODES_PER_STEP: usize = 16_384;
const META_NODES_PER_STEP: usize = 16_384;
const META_HEADINGS_PER_STEP: usize = 1_024;

#[wasm_bindgen(typescript_custom_section)]
const TYPESCRIPT_TYPES: &str = r#"
export interface ParserConfig {
  todoKeywords: string[];
  imgExtensions: string[];
}

/** Repeater marks (`+`, `++`, `.+`) and warning marks (`-`, `--`). */
export type RepeaterType = '+' | '++' | '.+' | '-' | '--';
export type TimeUnit = 'h' | 'd' | 'w' | 'm' | 'y';

export interface OrgRepeater {
  type: RepeaterType;
  value: number;
  unit: TimeUnit;
}

export interface OrgDate {
  date: string;
  active: boolean;
  hasTime: boolean;
  to?: string;
  repeater?: OrgRepeater;
  warning?: OrgRepeater;
  start: number;
  end: number;
}

export interface ParsedOrgTimestamp {
  date: string;
  active: boolean;
  hasTime: boolean;
  /** End of a time range such as `10:00-11:30`. */
  to?: string;
  repeater?: OrgRepeater;
  warning?: OrgRepeater;
}

export interface ClockEntry {
  start: number;
  end: number;
  date?: string;
  to?: string;
}

export interface Heading {
  level: number;
  title: string;
  start: number;
  end: number;
  priority?: string;
  tags?: string[];
  todoKeyword?: string;
  deadline?: OrgDate;
  scheduled?: OrgDate;
  closed?: OrgDate;
  clocks?: ClockEntry[];
}

export interface MetaInfo {
  id?: string;
  title?: string;
  description?: string;
  category?: string;
  previewImg?: string;
  fileTags?: string[];
  tags?: string[];
  images?: string[];
  headings?: Heading[];
  connectedNotes?: Record<string, string>;
  [key: string]: unknown;
}

export interface RawOrgNode {
  type: string;
  start: number;
  end: number;
  value?: string;
  level?: number;
  ordered?: boolean;
  checked?: boolean;
  properties?: Record<string, string>;
  children?: RawOrgNode[];
  title?: RawOrgNode;
  section?: RawOrgNode;
  meta?: MetaInfo;
}

export interface DiffEntry {
  type: string;
  start: number;
  end: number;
  value?: string;
}

export type RawOrgNodeArray = RawOrgNode[];
export type DiffEntryArray = DiffEntry[];
export type NullableParsedOrgTimestamp = ParsedOrgTimestamp | null;
/** @deprecated Use NullableParsedOrgTimestamp; timestamps carry no positions. */
export type NullableOrgDate = NullableParsedOrgTimestamp;
"#;

#[wasm_bindgen]
extern "C" {
    #[wasm_bindgen(typescript_type = "ParserConfig")]
    pub type ParserConfigValue;
    #[wasm_bindgen(typescript_type = "RawOrgNode")]
    pub type RawOrgNodeValue;
    #[wasm_bindgen(typescript_type = "RawOrgNodeArray")]
    pub type RawOrgNodeArrayValue;
    #[wasm_bindgen(typescript_type = "MetaInfo")]
    pub type MetaInfoValue;
    #[wasm_bindgen(typescript_type = "DiffEntryArray")]
    pub type DiffEntryArrayValue;
    #[wasm_bindgen(typescript_type = "NullableParsedOrgTimestamp")]
    pub type NullableParsedOrgTimestampValue;
}

fn serialize_js<T>(value: &impl Serialize) -> T
where
    T: JsCast,
{
    value
        .serialize(&serde_wasm_bindgen::Serializer::json_compatible())
        .unwrap_or(JsValue::NULL)
        .unchecked_into()
}

fn serialize_parser_meta(parser: &OrgParserInner) -> MetaInfoValue {
    let meta = tools::json::map_meta_positions(&parser.builder.arena.meta, parser.positions());
    serialize_js(&meta)
}

#[wasm_bindgen]
pub struct OrgParser {
    inner: OrgParserInner,
    config: ParserConfig,
    finished: bool,
    finalized: bool,
    stage: FinishStage,
}

enum FinishStage {
    Finalize,
    Meta(meta::collectors::MetaWalk),
    Flatten(tools::flat::Flattener),
    ExportMeta(tools::flat::MetaExport),
    Ready(tools::flat::FlatTree),
    Taken,
}

#[wasm_bindgen]
impl OrgParser {
    #[wasm_bindgen(constructor)]
    pub fn new(text: &str) -> OrgParser {
        Self::from_config(text, ParserConfig::default())
    }

    #[wasm_bindgen(js_name = withConfig)]
    pub fn with_config(text: &str, config: ParserConfigValue) -> Result<OrgParser, JsValue> {
        let config = serde_wasm_bindgen::from_value(config.into())
            .map_err(|error| JsValue::from_str(&error.to_string()))?;
        Ok(Self::from_config(text, config))
    }

    fn from_config(text: &str, config: ParserConfig) -> OrgParser {
        OrgParser {
            inner: OrgParserInner::with_config(text, config.clone()),
            config,
            finished: false,
            finalized: false,
            stage: FinishStage::Finalize,
        }
    }

    /// Access the parser config (todo keywords, etc.).
    pub fn config(&self) -> ParserConfigValue {
        serialize_js(&self.config)
    }

    pub fn advance(&mut self) -> bool {
        if self.finished {
            return true;
        }
        self.finished = self.inner.advance(TOKENS_PER_ADVANCE);
        self.finished
    }

    pub fn stop_at(&mut self, pos: usize) {
        self.inner.set_stop_at(pos);
    }

    pub fn stopped_at(&self) -> Option<usize> {
        self.inner.stopped_at()
    }

    pub fn clear_stop_at(&mut self) {
        if self.finishing_started() {
            return;
        }
        self.inner.clear_stop_at();
        if !self.inner.is_complete() {
            self.finished = false;
        }
    }

    pub fn parsed_pos(&self) -> usize {
        self.inner.current_utf16_pos()
    }

    pub fn is_done(&self) -> bool {
        self.inner.is_complete()
    }

    pub fn is_finished(&self) -> bool {
        self.finished
    }

    /// Return a snapshot of the arena in its current (possibly mid-parse) state.
    /// For a fully-finalized tree call `finalize()` first or use the top-level `parse()`.
    pub fn get_tree(&self) -> RawOrgNodeValue {
        serialize_js(&self.inner.to_json())
    }

    /// Apply finalization passes (position fixup + paragraph wrapping) to the
    /// arena in-place and return the fully-resolved tree.  Call this once after
    /// all `advance()` calls are done, before reading the tree.
    pub fn finalize(&mut self) -> RawOrgNodeValue {
        self.finalize_once();
        serialize_js(&self.inner.to_json())
    }

    /// Finalization changes ranges, so metadata computed earlier is dropped
    /// instead of surviving with stale positions.
    fn finalize_once(&mut self) {
        self.finished = true;
        while !self.finalize_pass() {}
    }

    fn finishing_started(&self) -> bool {
        self.finalized
            || !matches!(self.stage, FinishStage::Finalize)
            || self.inner.finalization_started()
    }

    fn finalize_pass(&mut self) -> bool {
        if !self.finalized && self.inner.finalize_step() {
            self.inner.builder.arena.meta = Default::default();
            self.finalized = true;
        }
        self.finalized
    }

    #[wasm_bindgen(js_name = finishFlat)]
    pub fn finish_flat(&mut self) -> FlatOrgTree {
        while !self.finish_step() {}
        self.take_flat().unwrap_or_else(|| FlatOrgTree {
            inner: tools::flat::flatten(&self.inner.builder.arena, self.inner.positions()),
        })
    }

    #[wasm_bindgen(js_name = finishStep)]
    pub fn finish_step(&mut self) -> bool {
        self.finished = true;
        let stage = std::mem::replace(&mut self.stage, FinishStage::Taken);
        self.stage = self.next_finish_stage(stage);
        matches!(self.stage, FinishStage::Ready(_) | FinishStage::Taken)
    }

    #[wasm_bindgen(js_name = takeFlat)]
    pub fn take_flat(&mut self) -> Option<FlatOrgTree> {
        match std::mem::replace(&mut self.stage, FinishStage::Taken) {
            FinishStage::Ready(inner) => Some(FlatOrgTree { inner }),
            other => {
                self.stage = other;
                None
            }
        }
    }

    fn next_finish_stage(&mut self, stage: FinishStage) -> FinishStage {
        match stage {
            FinishStage::Finalize if self.finalize_pass() => self.start_meta(),
            FinishStage::Meta(mut walk) => {
                let arena = &self.inner.builder.arena;
                if !walk.step(arena, &self.config, META_NODES_PER_STEP) {
                    return FinishStage::Meta(walk);
                }
                self.inner.builder.arena.meta = walk.finish();
                self.start_flatten()
            }
            FinishStage::Flatten(mut flattener) => {
                let (arena, positions) = (&self.inner.builder.arena, self.inner.positions());
                if !flattener.step(arena, positions, FLATTEN_NODES_PER_STEP) {
                    return FinishStage::Flatten(flattener);
                }
                FinishStage::ExportMeta(tools::flat::MetaExport::new(
                    flattener.finish(),
                    &arena.meta,
                ))
            }
            FinishStage::ExportMeta(mut export) => {
                let (meta, positions) = (&self.inner.builder.arena.meta, self.inner.positions());
                if !export.step(meta, positions, META_HEADINGS_PER_STEP) {
                    return FinishStage::ExportMeta(export);
                }
                FinishStage::Ready(export.finish())
            }
            other => other,
        }
    }

    fn restart_meta_export(&mut self) {
        let meta = &self.inner.builder.arena.meta;
        self.stage = match std::mem::replace(&mut self.stage, FinishStage::Taken) {
            FinishStage::ExportMeta(export) => FinishStage::ExportMeta(export.restart(meta)),
            other => other,
        };
    }

    fn start_meta(&self) -> FinishStage {
        if !self.inner.is_complete() {
            return self.start_flatten();
        }
        FinishStage::Meta(meta::collectors::MetaWalk::new(
            &self.inner.builder.arena,
            false,
        ))
    }

    fn start_flatten(&self) -> FinishStage {
        FinishStage::Flatten(tools::flat::Flattener::new(&self.inner.builder.arena))
    }

    pub fn to_sexp(&self) -> String {
        self.inner.builder.arena.to_sexp()
    }

    /// Run full meta extraction and return MetaInfo as a JS object.
    pub fn with_meta_info(&mut self) -> Result<MetaInfoValue, JsValue> {
        if !self.inner.is_complete() {
            return Err(JsValue::from_str(
                "with_meta_info requires a fully parsed document",
            ));
        }
        // Metadata needs final ranges: finalize a completed parse first.
        self.finalize_once();
        meta::with_meta_info_config(&mut self.inner.builder.arena, &self.config);
        self.restart_meta_export();
        Ok(serialize_parser_meta(&self.inner))
    }

    /// Run superficial (root-level keywords only) meta extraction.
    pub fn with_superficial_info(&mut self) -> MetaInfoValue {
        meta::with_superficial_info_config(&mut self.inner.builder.arena, &self.config);
        self.restart_meta_export();
        serialize_parser_meta(&self.inner)
    }

    /// Return previously computed meta (no recomputation).
    pub fn get_meta(&self) -> MetaInfoValue {
        serialize_parser_meta(&self.inner)
    }

    /// Returns all nodes in DFS tree-walk order as a flat JSON array.
    pub fn walk_tree_flat(&self) -> RawOrgNodeArrayValue {
        let nodes = walk_flat(&self.inner.builder.arena, self.inner.positions());
        serialize_js(&nodes)
    }
}

/// Parse org text and return the full AST as a JSON-serialisable object.
///
/// Uses the same finalization path as `parse_with_meta` (finalize_positions +
/// wrap_paragraphs), so the result is consistent with what all Rust tests verify.
#[wasm_bindgen]
pub fn parse(text: &str) -> RawOrgNodeValue {
    let mut parser = OrgParserInner::new(text);
    while !parser.advance(TOKENS_PER_ADVANCE) {}
    serialize_js(&parser.into_arena().to_json_utf16(text))
}

/// Parse org text, run full meta extraction, return the AST with meta attached.
#[wasm_bindgen]
pub fn parse_with_config(
    text: &str,
    config: ParserConfigValue,
) -> Result<RawOrgNodeValue, JsValue> {
    let config = serde_wasm_bindgen::from_value(config.into())
        .map_err(|error| JsValue::from_str(&error.to_string()))?;
    let mut parser = OrgParserInner::with_config(text, config);
    while !parser.advance(TOKENS_PER_ADVANCE) {}
    Ok(serialize_js(&parser.into_arena().to_json_utf16(text)))
}

#[wasm_bindgen]
pub fn parse_with_meta(text: &str) -> RawOrgNodeValue {
    let mut parser = OrgParserInner::new(text);
    while !parser.advance(TOKENS_PER_ADVANCE) {}
    let mut arena = parser.into_arena();
    meta::with_meta_info(&mut arena);
    serialize_js(&arena.to_json_utf16(text))
}

/// Per-node columns in document order: a node, then its title, section and
/// children. Ranges and the `*Ends` offsets are UTF-16 code units.
#[wasm_bindgen]
pub struct FlatOrgTree {
    inner: tools::flat::FlatTree,
}

#[wasm_bindgen]
impl FlatOrgTree {
    /// Node type names; `types` holds indexes into this list.
    #[wasm_bindgen(getter, js_name = typeNames)]
    pub fn type_names(&self) -> Vec<String> {
        self.inner.type_names.clone()
    }

    #[wasm_bindgen(getter)]
    pub fn types(&self) -> Vec<u8> {
        self.inner.types.clone()
    }

    #[wasm_bindgen(getter)]
    pub fn starts(&self) -> Vec<u32> {
        self.inner.starts.clone()
    }

    #[wasm_bindgen(getter)]
    pub fn ends(&self) -> Vec<u32> {
        self.inner.ends.clone()
    }

    /// Parent index of each node; the root has -1.
    #[wasm_bindgen(getter)]
    pub fn parents(&self) -> Vec<i32> {
        self.inner.parents.clone()
    }

    /// 0 for a child, 1 for a title, 2 for a section.
    #[wasm_bindgen(getter)]
    pub fn slots(&self) -> Vec<u8> {
        self.inner.slots.clone()
    }

    #[wasm_bindgen(getter, js_name = valueText)]
    pub fn value_text(&self) -> String {
        self.inner.values.text.clone()
    }

    #[wasm_bindgen(getter, js_name = valueEnds)]
    pub fn value_ends(&self) -> Vec<i32> {
        self.inner.values.ends.clone()
    }

    #[wasm_bindgen(getter, js_name = extrasText)]
    pub fn extras_text(&self) -> String {
        self.inner.extras.text.clone()
    }

    #[wasm_bindgen(getter, js_name = extrasEnds)]
    pub fn extras_ends(&self) -> Vec<i32> {
        self.inner.extras.ends.clone()
    }

    #[wasm_bindgen(getter, js_name = metaJson)]
    pub fn meta_json(&self) -> Option<String> {
        self.inner.meta.clone()
    }

    #[wasm_bindgen(getter, js_name = headingsText)]
    pub fn headings_text(&self) -> String {
        self.inner.headings.text.clone()
    }

    #[wasm_bindgen(getter, js_name = headingEnds)]
    pub fn heading_ends(&self) -> Vec<i32> {
        self.inner.headings.ends.clone()
    }
}

fn flat_tree(arena: &types::arena::Arena, text: &str) -> FlatOrgTree {
    let positions = PositionMap::from_text(text);
    FlatOrgTree {
        inner: tools::flat::flatten(arena, &positions),
    }
}

/// Parse org text into the flat tree; the same tree as `parse`.
#[wasm_bindgen]
pub fn parse_flat(text: &str) -> FlatOrgTree {
    let mut parser = OrgParserInner::new(text);
    while !parser.advance(TOKENS_PER_ADVANCE) {}
    flat_tree(&parser.into_arena(), text)
}

/// Parse org text into the flat tree with document metadata on the root; the
/// same tree as `parse_with_meta`.
#[wasm_bindgen]
pub fn parse_flat_with_meta(text: &str) -> FlatOrgTree {
    let mut parser = OrgParserInner::new(text);
    while !parser.advance(TOKENS_PER_ADVANCE) {}
    let mut arena = parser.into_arena();
    meta::with_meta_info(&mut arena);
    flat_tree(&arena, text)
}

/// Returns a JSON array of changed nodes between new_text and old_text.
#[wasm_bindgen]
pub fn get_diff(new_text: &str, old_text: &str) -> DiffEntryArrayValue {
    serialize_js(&diff::get_diff_utf16(new_text, old_text))
}

#[wasm_bindgen]
pub fn parse_org_timestamp(raw: &str) -> NullableParsedOrgTimestampValue {
    let parsed =
        meta::timestamp::parse_org_timestamp(raw).map(meta::types::ParsedOrgTimestamp::from);
    serialize_js(&parsed)
}

// ── walk_tree_flat helper ─────────────────────────────────────────────────────

fn walk_flat(arena: &types::arena::Arena, positions: &PositionMap) -> Vec<serde_json::Value> {
    let mut result = Vec::new();
    walk_node(arena, arena.root_id(), positions, &mut result);
    result
}

fn walk_node(
    arena: &types::arena::Arena,
    node_id: types::node::NodeId,
    positions: &PositionMap,
    out: &mut Vec<serde_json::Value>,
) {
    let node = arena.get(node_id);
    out.push(serde_json::json!({
        "type": node.node_type.as_str(),
        "start": positions.byte_to_utf16(node.start),
        "end": positions.byte_to_utf16(node.end),
        "value": node.value,
    }));

    // Mirror JS walkTree order: title → section → children
    if let Some(title_id) = node.title {
        walk_node(arena, title_id, positions, out);
    }
    if let Some(section_id) = node.section {
        walk_node(arena, section_id, positions, out);
    }
    for child_id in arena.plain_children(node_id) {
        walk_node(arena, child_id, positions, out);
    }
}
