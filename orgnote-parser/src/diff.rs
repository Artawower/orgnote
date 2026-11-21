use serde::{Deserialize, Serialize};

use crate::parser::parser::Parser;
use crate::tools::position::PositionMap;
use crate::types::{arena::Arena, node::NodeId, node_type::NodeType};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DiffEntry {
    #[serde(rename = "type")]
    pub node_type: String,
    pub start: usize,
    pub end: usize,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub value: Option<String>,
}

/// Compare new vs old org text, return list of changed nodes from new tree.
pub fn get_diff(new_text: &str, old_text: &str) -> Vec<DiffEntry> {
    let new_arena = parse_arena(new_text);
    let old_arena = parse_arena(old_text);
    find_diff(
        &new_arena,
        new_arena.root_id(),
        &old_arena,
        Some(old_arena.root_id()),
    )
}

pub fn get_diff_utf16(new_text: &str, old_text: &str) -> Vec<DiffEntry> {
    let positions = PositionMap::from_text(new_text);
    get_diff(new_text, old_text)
        .into_iter()
        .map(|mut entry| {
            entry.start = positions.byte_to_utf16(entry.start);
            entry.end = positions.byte_to_utf16(entry.end);
            entry
        })
        .collect()
}

fn parse_arena(text: &str) -> Arena {
    let mut p = Parser::new(text);
    while !p.advance(256) {}
    p.into_arena()
}

const SKIP_RANGE_TYPES: &[NodeType] = &[
    NodeType::Root,
    NodeType::Title,
    NodeType::Section,
    NodeType::List,
    NodeType::ListItem,
];

fn node_changed(
    new_arena: &Arena,
    new_id: NodeId,
    old_arena: &Arena,
    old_id: Option<NodeId>,
) -> bool {
    let new_node = new_arena.get(new_id);
    let Some(old_id) = old_id else { return true };
    let old_node = old_arena.get(old_id);

    let skip_range = SKIP_RANGE_TYPES.contains(&new_node.node_type);

    old_node.node_type != new_node.node_type
        || old_node.value != new_node.value
        || old_node.level != new_node.level
        || old_node.checked != new_node.checked
        || old_node.ordered != new_node.ordered
        || old_node.properties != new_node.properties
        || old_node.title.is_some() != new_node.title.is_some()
        || old_node.section.is_some() != new_node.section.is_some()
        || old_node.children.len() != new_node.children.len()
        || (!skip_range && old_node.start != new_node.start)
        || (!skip_range && old_node.end != new_node.end)
}

fn find_diff(
    new_arena: &Arena,
    new_id: NodeId,
    old_arena: &Arena,
    old_id: Option<NodeId>,
) -> Vec<DiffEntry> {
    let new_node = new_arena.get(new_id);

    if node_changed(new_arena, new_id, old_arena, old_id) {
        return vec![DiffEntry {
            node_type: new_node.node_type.as_str().to_string(),
            start: new_node.start,
            end: new_node.end,
            value: new_node.value.clone(),
        }];
    }

    let old_node = old_id.map(|id| old_arena.get(id));
    let mut result = Vec::new();

    let new_children: Vec<NodeId> = new_node.children.clone();
    for (i, &new_child) in new_children.iter().enumerate() {
        let old_child = old_node.and_then(|n| n.children.get(i).copied());
        result.extend(find_diff(new_arena, new_child, old_arena, old_child));
    }

    let new_title = new_node.title;
    let new_section = new_node.section;

    if let Some(title_id) = new_title {
        let old_title = old_node.and_then(|n| n.title);
        result.extend(find_diff(new_arena, title_id, old_arena, old_title));
    }
    if let Some(section_id) = new_section {
        let old_section = old_node.and_then(|n| n.section);
        result.extend(find_diff(new_arena, section_id, old_arena, old_section));
    }

    result
}
