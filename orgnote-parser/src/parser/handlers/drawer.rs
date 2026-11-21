use crate::parser::{builder::AstBuilder, context::ParseContext};
use crate::types::{arena::Arena, node::NodeId, node::OrgNode, node_type::NodeType};

const PROPERTIES_MARKER: &str = "PROPERTIES";
const END_MARKER: &str = "END";
/// Nodes that may precede an owner's property drawer, as in the TS parser.
const ALLOWED_PRECEDING: &[NodeType] = &[
    NodeType::Planning,
    NodeType::NewLine,
    NodeType::Indent,
    NodeType::Property,
    NodeType::Clock,
    NodeType::PropertyDrawer,
];

/// Track `:PROPERTIES:` and, on its `:END:`, wrap the lines between them into
/// a `propertyDrawer`. Other drawers keep their marker lines as plain
/// `property` nodes and their bodies as regular content.
pub fn on_property_line(
    builder: &mut AstBuilder,
    ctx: &mut ParseContext,
    name: &str,
    property_id: NodeId,
) {
    if name.eq_ignore_ascii_case(PROPERTIES_MARKER) {
        ctx.drawer.open_properties = Some(property_id);
        return;
    }
    if !name.eq_ignore_ascii_case(END_MARKER) {
        return;
    }
    if let Some(open_id) = ctx.drawer.open_properties.take() {
        wrap(builder, open_id, property_id);
    }
}

/// Root and headline sections own property drawers; list items do not.
fn drawer_owner(arena: &Arena, container_id: NodeId) -> Option<NodeId> {
    let container = arena.get(container_id);
    if container.is(NodeType::Root) {
        return Some(container_id);
    }
    let owner_id = container.parent?;
    (container.is(NodeType::Section) && arena.get(owner_id).is(NodeType::Headline))
        .then_some(owner_id)
}

fn first_drawer_index(arena: &Arena, children: &[NodeId], open_index: usize) -> usize {
    let open_start = arena.get(children[open_index]).start;
    let indented = open_index
        .checked_sub(1)
        .map(|index| arena.get(children[index]))
        .is_some_and(|node| node.is(NodeType::Indent) && node.end == open_start);
    if indented { open_index - 1 } else { open_index }
}

fn leads_owner(arena: &Arena, preceding: &[NodeId]) -> bool {
    preceding
        .iter()
        .all(|&id| ALLOWED_PRECEDING.contains(&arena.get(id).node_type))
}

fn wrap(builder: &mut AstBuilder, open_id: NodeId, end_id: NodeId) -> Option<NodeId> {
    let arena = &mut builder.arena;
    let container_id = arena.get(open_id).parent?;
    if arena.get(end_id).parent != Some(container_id) {
        return None;
    }
    let owner_id = drawer_owner(arena, container_id)?;
    let children = &arena.get(container_id).children;
    let open_index = children.iter().position(|&id| id == open_id)?;
    let end_index = children.iter().position(|&id| id == end_id)?;
    let first_index = first_drawer_index(arena, children, open_index);
    if !leads_owner(arena, &children[..first_index]) {
        return None;
    }

    let lines = arena
        .get_mut(container_id)
        .children
        .drain(first_index..=end_index)
        .collect::<Vec<_>>();
    let start = arena.get(lines[0]).start;
    let drawer_id = arena.alloc(OrgNode::new(
        NodeType::PropertyDrawer,
        start,
        arena.get(end_id).end,
    ));
    lines
        .iter()
        .for_each(|&id| arena.append_child(drawer_id, id));
    arena.get_mut(drawer_id).parent = Some(container_id);
    arena
        .get_mut(container_id)
        .children
        .insert(first_index, drawer_id);
    copy_entries_to_owner(arena, &lines, owner_id);
    builder.save_last_node(drawer_id);
    Some(drawer_id)
}

fn copy_entries_to_owner(arena: &mut Arena, lines: &[NodeId], owner_id: NodeId) {
    let entries = lines
        .iter()
        .filter_map(|&id| arena.get(id).properties.as_ref())
        .filter_map(|properties| {
            Some((
                properties.get("key")?.to_lowercase(),
                properties.get("value")?.clone(),
            ))
        })
        .collect::<Vec<_>>();
    let owner_properties = arena.get_mut(owner_id).properties.get_or_insert_default();
    owner_properties.extend(entries);
}
