use crate::parser::{builder::AstBuilder, context::ParseContext};
use crate::types::{node::NodeId, node::OrgNode, node_type::NodeType};

/// Scan from `start` in `input` for `\begin{name}...\end{name}`.
/// Returns `(node_id, end_pos)` on success, None otherwise.
pub fn try_handle(
    builder: &mut AstBuilder,
    ctx: &ParseContext,
    start: usize,
) -> Option<(NodeId, usize)> {
    let slice = builder.input_slice(start, builder.input_len()).to_string();

    if !slice.starts_with("\\begin{") {
        return None;
    }

    let after_open = &slice["\\begin{".len()..];
    let close_brace = after_open.find('}')?;
    let name = &after_open[..close_brace];

    if name.is_empty() {
        return None;
    }

    let end_marker = format!("\\end{{{}}}", name);
    let end_offset = slice.find(end_marker.as_str())? + end_marker.len();
    let end_pos = start + end_offset;

    let raw = slice.get(..end_offset)?.to_string();
    let mut node = OrgNode::new(NodeType::LatexEnvironment, start, end_pos);
    node.value = Some(raw);
    let id = builder.arena.alloc(node);

    // Attach directly to section or root (bypass complex parent matching)
    let parent_id = ctx.last_section.unwrap_or_else(|| builder.arena.root_id());
    builder.arena.append_child(parent_id, id);

    Some((id, end_pos))
}
