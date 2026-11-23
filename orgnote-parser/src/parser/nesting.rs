use crate::types::{arena::Arena, node::NodeId, node_type::NodeType};

/// Headlines, lists and blocks with Org content together nest at most this
/// deep; a deeper headline or list becomes a sibling of the deepest allowed
/// node, and a deeper block keeps its body as text. Text, ranges and `level`
/// stay as written; only parent links are clamped, so recursive consumers
/// (serialization, metadata, the JS tree walkers) can never overflow the stack.
pub const MAX_NESTING_DEPTH: usize = 128;
/// Headlines stop one level earlier, so a list always fits in their section.
const MAX_HEADLINE_DEPTH: usize = MAX_NESTING_DEPTH - 1;

/// True when a headline may nest inside `headline_id`.
pub fn can_nest_headline_inside(arena: &Arena, headline_id: NodeId) -> bool {
    nesting_depth(arena, headline_id) < MAX_HEADLINE_DEPTH
}

/// True when a list may nest inside the last item of `list_id`.
pub fn can_nest_list_inside(arena: &Arena, list_id: NodeId) -> bool {
    nesting_depth(arena, list_id) < MAX_NESTING_DEPTH
}

/// True when the body `body_id` may hold parsed Org content.
pub fn can_parse_block_body(arena: &Arena, body_id: NodeId) -> bool {
    nesting_depth(arena, body_id) < MAX_NESTING_DEPTH
}

/// Nesting levels from `node_id` up to the root, itself included, plus the
/// levels of the documents this tree is nested in. Stops at the cap, so the
/// walk is bounded.
pub fn nesting_depth(arena: &Arena, node_id: NodeId) -> usize {
    let own = std::iter::successors(Some(node_id), |&id| arena.get(id).parent)
        .filter(|&id| is_nesting_level(arena.get(id).node_type))
        .take(MAX_NESTING_DEPTH)
        .count();
    arena.nesting_base.saturating_add(own)
}

fn is_nesting_level(node_type: NodeType) -> bool {
    matches!(
        node_type,
        NodeType::Headline
            | NodeType::List
            | NodeType::QuoteBlock
            | NodeType::VerseBlock
            | NodeType::CustomBlock
    )
}
