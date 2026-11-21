use crate::parser::{builder::AstBuilder, context::ParseContext};
use crate::types::{node::NodeId, node::OrgNode, node_type::NodeType};

/// 5+ consecutive dashes at line start → HorizontalRule leaf.
pub fn create(
    builder: &mut AstBuilder,
    ctx: &ParseContext,
    start: usize,
    end: usize,
    raw: &str,
) -> Option<NodeId> {
    let mut node = OrgNode::new(NodeType::HorizontalRule, start, end);
    node.value = Some(raw.to_string());
    let id = builder.arena.alloc(node);
    builder.attach_to_tree(ctx, id);
    Some(id)
}
