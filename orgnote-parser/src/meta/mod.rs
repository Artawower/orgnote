pub mod collectors;
pub mod timestamp;
pub mod types;

use crate::types::{arena::Arena, config::ParserConfig};
use types::MetaInfo;

/// Full meta extraction pass over the entire AST.
pub fn with_meta_info(arena: &mut Arena) -> &MetaInfo {
    with_meta_info_config(arena, &ParserConfig::default())
}

pub fn with_meta_info_config<'a>(arena: &'a mut Arena, config: &ParserConfig) -> &'a MetaInfo {
    arena.meta = collectors::collect_with_config(arena, false, config);
    &arena.meta
}

/// Superficial extraction: only root-level keywords (fast path for previews).
pub fn with_superficial_info(arena: &mut Arena) -> &MetaInfo {
    with_superficial_info_config(arena, &ParserConfig::default())
}

pub fn with_superficial_info_config<'a>(
    arena: &'a mut Arena,
    config: &ParserConfig,
) -> &'a MetaInfo {
    arena.meta = collectors::collect_with_config(arena, true, config);
    &arena.meta
}
