use serde_json::{Map, Value, json};

use crate::tools::json::map_meta_positions;
use crate::tools::position::PositionMap;
use crate::types::{arena::Arena, node::OrgNode};

/// Parent of the root in [`FlatTree::parents`].
pub const NO_PARENT: i32 = -1;
/// Where a node sits in its parent, in [`FlatTree::slots`].
pub const SLOT_CHILD: u8 = 0;
pub const SLOT_TITLE: u8 = 1;
pub const SLOT_SECTION: u8 = 2;

/// The tree as parallel per-node columns in document order (a node, then its
/// title, section and children), so a consumer builds every node in one pass
/// without recursion. Ranges are UTF-16 code units; rare fields live in
/// `extras` keyed by node index.
#[derive(Debug, Default)]
pub struct FlatTree {
    pub type_names: Vec<String>,
    pub types: Vec<u8>,
    pub starts: Vec<u32>,
    pub ends: Vec<u32>,
    pub parents: Vec<i32>,
    pub slots: Vec<u8>,
    pub values: Vec<Option<String>>,
    pub extras: Map<String, Value>,
}

pub fn flatten(arena: &Arena, positions: &PositionMap) -> FlatTree {
    let mut tree = FlatTree::default();
    let mut stack = vec![(arena.root_id(), NO_PARENT, SLOT_CHILD)];
    while let Some((node_id, parent, slot)) = stack.pop() {
        let index = tree.push(arena.get(node_id), positions, (parent, slot));
        let parent = index as i32;
        let node = arena.get(node_id);
        // Pushed in reverse, so they pop as title, section, then children.
        let children = node
            .children
            .iter()
            .rev()
            .copied()
            .filter(|&id| Some(id) != node.title && Some(id) != node.section)
            .map(|id| (id, parent, SLOT_CHILD));
        stack.extend(children);
        stack.extend(node.section.map(|id| (id, parent, SLOT_SECTION)));
        stack.extend(node.title.map(|id| (id, parent, SLOT_TITLE)));
    }
    tree.add_root_meta(arena, positions);
    tree
}

impl FlatTree {
    fn push(&mut self, node: &OrgNode, positions: &PositionMap, place: (i32, u8)) -> usize {
        let index = self.types.len();
        let type_index = self.type_index(node.node_type.as_str());
        self.types.push(type_index);
        self.starts.push(positions.byte_to_utf16(node.start) as u32);
        self.ends.push(positions.byte_to_utf16(node.end) as u32);
        self.parents.push(place.0);
        self.slots.push(place.1);
        self.values.push(node.value.clone());
        let extra = node_extra(node);
        if !extra.is_empty() {
            self.extras.insert(index.to_string(), Value::Object(extra));
        }
        index
    }

    fn type_index(&mut self, name: &str) -> u8 {
        let index = self
            .type_names
            .iter()
            .position(|known| known == name)
            .unwrap_or_else(|| {
                self.type_names.push(name.to_string());
                self.type_names.len() - 1
            });
        index as u8
    }

    fn add_root_meta(&mut self, arena: &Arena, positions: &PositionMap) {
        if arena.meta.is_empty() {
            return;
        }
        let meta = json!(map_meta_positions(&arena.meta, positions));
        let root = self.extras.entry("0").or_insert_with(|| json!({}));
        if let Value::Object(fields) = root {
            fields.insert("meta".to_string(), meta);
        }
    }
}

/// The optional node fields other than `value`, as in the JSON tree.
fn node_extra(node: &OrgNode) -> Map<String, Value> {
    let mut extra = Map::new();
    let has_properties = node.properties.as_ref().is_some_and(|p| !p.is_empty());
    let has_fields = node.level.is_some()
        || node.ordered.is_some()
        || node.checked.is_some()
        || has_properties
        || node.link_type.is_some();
    if !has_fields {
        return extra;
    }
    let fields = [
        ("level", node.level.map(|level| json!(level))),
        ("ordered", node.ordered.map(|ordered| json!(ordered))),
        ("checked", node.checked.map(|checked| json!(checked))),
        (
            "properties",
            node.properties
                .as_ref()
                .filter(|p| !p.is_empty())
                .map(|p| json!(p)),
        ),
        (
            "meta",
            node.link_type
                .map(|link_type| json!({ "linkType": link_type })),
        ),
    ];
    fields
        .into_iter()
        .filter_map(|(name, value)| Some((name.to_string(), value?)))
        .for_each(|(name, value)| {
            extra.insert(name, value);
        });
    extra
}
