use crate::parser::{builder::AstBuilder, context::ParseContext};
use crate::tokenizer::token::TokenKind;
use crate::types::node::NodeId;
use crate::types::{node::OrgNode, node_type::NodeType};

/// Returns true if `#` at line start is followed by `+` (keyword start)
pub fn is_keyword_start(next_kind: Option<TokenKind>) -> bool {
    next_kind == Some(TokenKind::Plus)
}

/// Create the Keyword node and enter keyword accumulation mode
pub fn begin(
    builder: &mut AstBuilder,
    ctx: &mut ParseContext,
    hash_start: usize,
    plus_end: usize,
) -> NodeId {
    let kw_id = builder
        .arena
        .alloc(OrgNode::new(NodeType::Keyword, hash_start, plus_end));
    ctx.inside_keyword = true;
    ctx.last_keyword = Some(kw_id);
    kw_id
}

/// Called on NewLine — finalizes keyword, returns signal for block detection
pub fn end_of_line(builder: &mut AstBuilder, ctx: &mut ParseContext) -> EndOfLineSignal {
    if !ctx.inside_keyword {
        return EndOfLineSignal::None;
    }
    ctx.inside_keyword = false;
    ctx.keyword_past_colon = false;

    let kw_id = match ctx.last_keyword {
        Some(id) => id,
        None => return EndOfLineSignal::None,
    };

    convert_filetags_value(builder, kw_id);
    let full_text = collect_text(builder, kw_id);
    let lower = full_text.to_lowercase();
    let trimmed = lower.trim_start_matches("#+").trim_start();

    if trimmed.starts_with("begin_") || trimmed.starts_with("begin:") {
        if is_known_unclosable(builder, ctx, kw_id, &full_text) {
            ctx.last_keyword = None;
            return EndOfLineSignal::None;
        }
        return EndOfLineSignal::BlockBegin(kw_id);
    }
    if trimmed.starts_with("end_") || trimmed == "end:" {
        // Validate that the end keyword matches the currently open block.
        // A mismatched #+END_FOO when #+BEGIN_BAR is open is treated as plain
        // keyword text so that malformed org doesn't silently corrupt the tree.
        let end_name: String = if trimmed == "end:" {
            ":".to_string()
        } else {
            trimmed["end_".len()..]
                .split_whitespace()
                .next()
                .unwrap_or("")
                .to_string()
        };
        let matches_open = ctx
            .block
            .block_begin_name
            .as_deref()
            .map(|n| n == end_name)
            .unwrap_or(true); // no open block → let block::end handle gracefully
        if matches_open {
            return EndOfLineSignal::BlockEnd(kw_id);
        }
        // Mismatched: treat as plain keyword, don't close the block.
        ctx.last_keyword = None;
        return EndOfLineSignal::None;
    }
    if trimmed.starts_with("call:") {
        return EndOfLineSignal::BabelCall(kw_id);
    }

    ctx.last_keyword = None;
    EndOfLineSignal::None
}

fn is_known_unclosable(
    builder: &AstBuilder,
    ctx: &ParseContext,
    kw_id: NodeId,
    text: &str,
) -> bool {
    let Some(name) = super::block::extract_block_name(text) else {
        return false;
    };
    let start = builder.arena.get(kw_id).start;
    ctx.block
        .unclosable
        .iter()
        .any(|(unclosable, until)| *unclosable == name && start < *until)
}

pub enum EndOfLineSignal {
    None,
    BlockBegin(NodeId),
    BlockEnd(NodeId),
    BabelCall(NodeId),
}

pub fn collect_text(builder: &AstBuilder, kw_id: NodeId) -> String {
    builder.arena.raw_value(kw_id)
}

/// `#+FILETAGS: :a:b:` — the value is a tag list, as in TS.
fn convert_filetags_value(builder: &mut AstBuilder, kw_id: NodeId) {
    let children = &builder.arena.get(kw_id).children;
    let (Some(&key_id), Some(&value_id), 2) = (children.first(), children.get(1), children.len())
    else {
        return;
    };
    let key = builder.arena.raw_value(key_id).to_lowercase();
    let value = builder.arena.raw_value(value_id);
    if !key.starts_with("#+filetags:") || super::headline::tag_list_start(&value) != Some(0) {
        return;
    }
    let start = builder.arena.get(value_id).start;
    let tag_list_id = super::headline::create_tag_list(builder, &value, start);
    builder.arena.get_mut(kw_id).children[1] = tag_list_id;
    builder.arena.get_mut(tag_list_id).parent = Some(kw_id);
}

/// Convert a `#+CALL:` keyword node into a `babelCall` element node.
/// Reuses the same NodeId, just changes the NodeType.
pub fn finalize_babel_call(builder: &mut AstBuilder, kw_id: NodeId) -> NodeId {
    use crate::types::node_type::NodeType;
    builder.arena.get_mut(kw_id).node_type = NodeType::BabelCall;
    kw_id
}
