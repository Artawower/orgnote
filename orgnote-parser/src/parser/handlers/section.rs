use crate::parser::{builder::AstBuilder, context::ParseContext};
use crate::types::{arena::Arena, node::NodeId, node::OrgNode, node_type::NodeType};

pub fn get_or_create(
    builder: &mut AstBuilder,
    ctx: &mut ParseContext,
    parent_id: NodeId,
) -> NodeId {
    if let Some(section_id) = builder.arena.get(parent_id).section {
        ctx.last_section = Some(section_id);
        return section_id;
    }

    let last_end = builder.last_pos;
    let section = OrgNode::new(NodeType::Section, last_end, last_end);
    let section_id = builder.arena.alloc(section);

    // NOTE: Section is NOT added to parent.children — it is stored in parent.section only.
    // This is an intentional invariant. Serializers (to_sexp, to_json) handle
    // section separately from regular children. Never call append_child for sections.
    builder.arena.get_mut(parent_id).section = Some(section_id);
    builder.arena.get_mut(section_id).parent = Some(parent_id);
    ctx.last_section = Some(section_id);
    section_id
}

pub fn get_or_create_for_last_node(builder: &mut AstBuilder, ctx: &mut ParseContext) {
    let mut current = builder.last_node;

    loop {
        let node = builder.arena.get(current);
        match node.node_type {
            NodeType::Headline | NodeType::ListItem => {
                get_or_create(builder, ctx, current);
                return;
            }
            NodeType::Section => {
                ctx.last_section = Some(current);
                return;
            }
            NodeType::Root => return,
            _ => {
                let Some(parent) = node.parent else {
                    return;
                };
                current = parent;
            }
        }
    }
}

/// Remove a section left without children, so its owner has none.
pub fn drop_if_empty(arena: &mut Arena, section_id: NodeId) {
    let section = arena.get(section_id);
    if !section.is(NodeType::Section) || !section.children.is_empty() {
        return;
    }
    if let Some(owner_id) = section.parent {
        arena.get_mut(owner_id).section = None;
    }
}
