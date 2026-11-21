use crate::types::{arena::Arena, node::NodeId, node_type::NodeType};

/// Headlines and lists together nest at most this deep; a deeper one becomes
/// a sibling of the deepest allowed node. Text, ranges and `level` stay as
/// written; only parent links are clamped, so recursive consumers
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

/// Headlines and lists from `node_id` up to the root, itself included. Stops
/// at the cap, so the walk is bounded.
fn nesting_depth(arena: &Arena, node_id: NodeId) -> usize {
    std::iter::successors(Some(node_id), |&id| arena.get(id).parent)
        .filter(|&id| arena.get(id).is(NodeType::Headline) || arena.get(id).is(NodeType::List))
        .take(MAX_NESTING_DEPTH)
        .count()
}
