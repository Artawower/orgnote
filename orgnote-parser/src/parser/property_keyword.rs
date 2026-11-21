use crate::types::{arena::Arena, node::NodeId, node_type::NodeType};

const PROPERTY_KEYWORD: &str = "#+property:";

/// Post-processing pass, as in TS: `#+PROPERTY: NAME VALUE` adds `NAME` to the
/// `properties` of the nearest headline, or of the root. Per Org, NAME is the
/// first word of the value and VALUE the rest, so `NAME VALUE` sets `NAME`.
/// Later keywords override earlier ones.
pub fn collect_property_keywords(arena: &mut Arena) {
    property_keywords_in_order(arena)
        .into_iter()
        .filter_map(|(keyword_id, owner_id)| {
            name_value(arena, keyword_id).map(|entry| (owner_id, entry))
        })
        .collect::<Vec<_>>()
        .into_iter()
        .for_each(|(owner_id, (name, value))| {
            let properties = arena.get_mut(owner_id).properties.get_or_insert_default();
            properties.insert(name, value);
        });
}

/// Property keywords with their owners, in document order. Iterative, so deep
/// trees cannot overflow the WASM stack.
fn property_keywords_in_order(arena: &Arena) -> Vec<(NodeId, NodeId)> {
    let mut found = Vec::new();
    let mut stack = vec![(arena.root_id(), arena.root_id())];
    while let Some((node_id, owner_id)) = stack.pop() {
        let node = arena.get(node_id);
        if is_property_keyword(arena, node_id) {
            found.push((node_id, owner_id));
        }
        let owner_id = if node.is(NodeType::Headline) {
            node_id
        } else {
            owner_id
        };
        let ordered = node
            .title
            .into_iter()
            .chain(node.section)
            .chain(arena.plain_children(node_id))
            .collect::<Vec<_>>();
        stack.extend(
            ordered
                .into_iter()
                .rev()
                .map(|child_id| (child_id, owner_id)),
        );
    }
    found
}

fn is_property_keyword(arena: &Arena, node_id: NodeId) -> bool {
    let node = arena.get(node_id);
    node.is(NodeType::Keyword)
        && node.children.first().is_some_and(|&key_id| {
            arena
                .raw_value(key_id)
                .trim()
                .eq_ignore_ascii_case(PROPERTY_KEYWORD)
        })
}

fn name_value(arena: &Arena, keyword_id: NodeId) -> Option<(String, String)> {
    let raw = arena.get(keyword_id).children[1..]
        .iter()
        .map(|&id| arena.raw_value(id))
        .collect::<String>();
    let mut parts = raw.trim().splitn(2, char::is_whitespace);
    let name = parts.next().filter(|name| !name.is_empty())?;
    let value = parts.next().unwrap_or_default().trim();
    Some((name.to_string(), value.to_string()))
}
