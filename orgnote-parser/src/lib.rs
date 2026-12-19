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

export type NullableParsedOrgTimestamp = ParsedOrgTimestamp | null;
"#;

#[wasm_bindgen]
extern "C" {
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

#[wasm_bindgen]
pub struct OrgParser {
    inner: OrgParserInner,
    config: ParserConfig,
    finished: bool,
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
        let config = ParserConfig::default();
        OrgParser {
            inner: OrgParserInner::with_config(text, config.clone()),
            config,
            finished: false,
            stage: FinishStage::Finalize,
        }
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

    pub fn parsed_pos(&self) -> usize {
        self.inner.current_utf16_pos()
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
            FinishStage::Finalize if self.inner.finalize_step() => self.start_meta(),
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

#[wasm_bindgen]
pub fn parse_flat(text: &str) -> FlatOrgTree {
    let mut parser = OrgParserInner::new(text);
    while !parser.advance(TOKENS_PER_ADVANCE) {}
    flat_tree(&parser.into_arena(), text)
}

#[wasm_bindgen]
pub fn parse_flat_with_meta(text: &str) -> FlatOrgTree {
    let mut parser = OrgParserInner::new(text);
    while !parser.advance(TOKENS_PER_ADVANCE) {}
    let mut arena = parser.into_arena();
    meta::with_meta_info(&mut arena);
    flat_tree(&arena, text)
}

#[wasm_bindgen]
pub fn parse_org_timestamp(raw: &str) -> NullableParsedOrgTimestampValue {
    let parsed =
        meta::timestamp::parse_org_timestamp(raw).map(meta::types::ParsedOrgTimestamp::from);
    serialize_js(&parsed)
}
