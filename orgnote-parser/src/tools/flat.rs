use serde_json::{Map, Value, json};

use crate::meta::types::MetaInfo;
use crate::tools::json::map_heading_positions;
use crate::tools::position::PositionMap;
use crate::types::{
    arena::Arena,
    node::{NodeId, OrgNode},
};

/// Parent of the root in [`FlatTree::parents`].
pub const NO_PARENT: i32 = -1;
/// Where a node sits in its parent, in [`FlatTree::slots`].
pub const SLOT_CHILD: u8 = 0;
pub const SLOT_TITLE: u8 = 1;
pub const SLOT_SECTION: u8 = 2;
pub const NO_VALUE: i32 = -1;

#[derive(Debug, Default)]
pub struct TextColumn {
    pub text: String,
    pub ends: Vec<i32>,
    utf16_len: usize,
}

impl TextColumn {
    fn push(&mut self, item: Option<&str>) {
        let Some(item) = item else {
            self.ends.push(NO_VALUE);
            return;
        };
        self.text.push_str(item);
        self.utf16_len += item.encode_utf16().count();
        self.ends.push(self.utf16_len as i32);
    }

    pub fn get(&self, index: usize) -> Option<String> {
        let end = usize::try_from(self.ends[index]).ok()?;
        let start = self.ends[..index]
            .iter()
            .rev()
            .find_map(|&previous| usize::try_from(previous).ok())
            .unwrap_or(0);
        let units: Vec<u16> = self.text.encode_utf16().collect();
        Some(String::from_utf16_lossy(&units[start..end]))
    }
}

#[derive(Debug, Default)]
pub struct FlatTree {
    pub type_names: Vec<String>,
    pub types: Vec<u8>,
    pub starts: Vec<u32>,
    pub ends: Vec<u32>,
    pub parents: Vec<i32>,
    pub slots: Vec<u8>,
    pub values: TextColumn,
    pub extras: TextColumn,
    pub meta: Option<String>,
    pub headings: TextColumn,
}

pub fn flatten(arena: &Arena, positions: &PositionMap) -> FlatTree {
    let mut flattener = Flattener::new(arena);
    while !flattener.step(arena, positions, usize::MAX) {}
    let mut export = MetaExport::new(flattener.finish(), &arena.meta);
    while !export.step(&arena.meta, positions, usize::MAX) {}
    export.finish()
}

#[derive(Debug)]
pub struct Flattener {
    tree: FlatTree,
    stack: Vec<(NodeId, i32, u8)>,
}

impl Flattener {
    pub fn new(arena: &Arena) -> Self {
        Self {
            tree: FlatTree::default(),
            stack: vec![(arena.root_id(), NO_PARENT, SLOT_CHILD)],
        }
    }

    pub fn step(&mut self, arena: &Arena, positions: &PositionMap, max_nodes: usize) -> bool {
        for _ in 0..max_nodes {
            let Some((node_id, parent, slot)) = self.stack.pop() else {
                return true;
            };
            let node = arena.get(node_id);
            let index = self.tree.push(node, positions, (parent, slot));
            push_parts(&mut self.stack, node, index as i32);
        }
        self.stack.is_empty()
    }

    pub fn finish(self) -> FlatTree {
        self.tree
    }
}

#[derive(Debug)]
pub struct MetaExport {
    tree: FlatTree,
    next_heading: usize,
}

impl MetaExport {
    pub fn new(mut tree: FlatTree, meta: &MetaInfo) -> Self {
        tree.meta = (!meta.is_empty()).then(|| meta_without_headings(meta));
        tree.headings = TextColumn::default();
        Self {
            tree,
            next_heading: 0,
        }
    }

    pub fn restart(self, meta: &MetaInfo) -> Self {
        Self::new(self.tree, meta)
    }

    pub fn step(&mut self, meta: &MetaInfo, positions: &PositionMap, max_headings: usize) -> bool {
        let headings = meta.headings.as_deref().unwrap_or_default();
        let end = self
            .next_heading
            .saturating_add(max_headings)
            .min(headings.len());
        headings[self.next_heading..end].iter().for_each(|heading| {
            let mut heading = heading.clone();
            map_heading_positions(&mut heading, positions);
            self.tree.headings.push(Some(&canonical_json(&heading)));
        });
        self.next_heading = end;
        end == headings.len()
    }

    pub fn finish(self) -> FlatTree {
        self.tree
    }
}

fn meta_without_headings(meta: &MetaInfo) -> String {
    canonical_json(&meta.with_empty_headings())
}

fn canonical_json(record: &impl serde::Serialize) -> String {
    serde_json::to_value(record)
        .map(|value| value.to_string())
        .unwrap_or_default()
}

fn push_parts(stack: &mut Vec<(NodeId, i32, u8)>, node: &OrgNode, parent: i32) {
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

impl FlatTree {
    fn push(&mut self, node: &OrgNode, positions: &PositionMap, place: (i32, u8)) -> usize {
        let index = self.types.len();
        let type_index = self.type_index(node.node_type.as_str());
        self.types.push(type_index);
        self.starts.push(positions.byte_to_utf16(node.start) as u32);
        self.ends.push(positions.byte_to_utf16(node.end) as u32);
        self.parents.push(place.0);
        self.slots.push(place.1);
        self.values.push(node.value.as_deref());
        let extra = node_extra(node);
        let extra_json = (!extra.is_empty()).then(|| Value::Object(extra).to_string());
        self.extras.push(extra_json.as_deref());
        index
    }

    pub fn value(&self, index: usize) -> Option<String> {
        self.values.get(index)
    }

    pub fn extra(&self, index: usize) -> Option<Value> {
        self.extras
            .get(index)
            .and_then(|json| serde_json::from_str(&json).ok())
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
