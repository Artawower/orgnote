use serde_json::{Map, Value, json};

use crate::meta::types::{ClockEntry, Heading, MetaInfo, OrgDate};
use crate::tools::position::PositionMap;
use crate::types::{arena::Arena, node::NodeId, node::OrgNode};

pub fn serialize(arena: &Arena) -> Value {
    Serializer::new(arena, None).serialize()
}

pub fn serialize_utf16(arena: &Arena, text: &str) -> Value {
    let positions = PositionMap::from_text(text);
    serialize_with_positions(arena, &positions)
}

pub fn serialize_with_positions(arena: &Arena, positions: &PositionMap) -> Value {
    Serializer::new(arena, Some(positions)).serialize()
}

struct Serializer<'a> {
    arena: &'a Arena,
    positions: Option<&'a PositionMap>,
}

impl<'a> Serializer<'a> {
    fn new(arena: &'a Arena, positions: Option<&'a PositionMap>) -> Self {
        Self { arena, positions }
    }

    fn serialize(&self) -> Value {
        self.node_to_value(self.arena.root_id())
    }

    fn node_to_value(&self, node_id: NodeId) -> Value {
        let node = self.arena.get(node_id);
        let mut value = self.base_node_value(node);
        self.append_children(node_id, &mut value);
        self.append_linked_node("title", node.title, &mut value);
        self.append_linked_node("section", node.section, &mut value);
        if node_id == self.arena.root_id() {
            self.append_meta(&mut value);
        }
        Value::Object(value)
    }

    fn base_node_value(&self, node: &OrgNode) -> Map<String, Value> {
        let mut value = Map::new();
        value.insert("type".to_string(), json!(node.node_type.as_str()));
        value.insert("start".to_string(), json!(self.position(node.start)));
        value.insert("end".to_string(), json!(self.position(node.end)));
        append_optional_fields(node, &mut value);
        value
    }

    fn append_children(&self, node_id: NodeId, value: &mut Map<String, Value>) {
        let children = self
            .arena
            .plain_children(node_id)
            .map(|child_id| self.node_to_value(child_id))
            .collect::<Vec<_>>();

        if !children.is_empty() {
            value.insert("children".to_string(), json!(children));
        }
    }

    fn append_linked_node(
        &self,
        field_name: &str,
        node_id: Option<NodeId>,
        value: &mut Map<String, Value>,
    ) {
        if let Some(id) = node_id {
            value.insert(field_name.to_string(), self.node_to_value(id));
        }
    }

    fn append_meta(&self, value: &mut Map<String, Value>) {
        if self.arena.meta.is_empty() {
            return;
        }
        value.insert("meta".to_string(), json!(self.mapped_meta()));
    }

    fn mapped_meta(&self) -> MetaInfo {
        self.positions.map_or_else(
            || self.arena.meta.clone(),
            |positions| map_meta_positions(&self.arena.meta, positions),
        )
    }

    fn position(&self, byte: usize) -> usize {
        self.positions
            .map_or(byte, |positions| positions.byte_to_utf16(byte))
    }
}

pub fn map_meta_positions(meta: &MetaInfo, positions: &PositionMap) -> MetaInfo {
    let mut mapped = meta.clone();
    if let Some(headings) = &mut mapped.headings {
        headings
            .iter_mut()
            .for_each(|heading| map_heading_positions(heading, positions));
    }
    mapped
}

pub fn map_heading_positions(heading: &mut Heading, positions: &PositionMap) {
    heading.start = positions.byte_to_utf16(heading.start);
    heading.end = positions.byte_to_utf16(heading.end);
    [
        &mut heading.deadline,
        &mut heading.scheduled,
        &mut heading.closed,
    ]
    .into_iter()
    .flatten()
    .for_each(|date| map_date_positions(date, positions));
    if let Some(clocks) = &mut heading.clocks {
        clocks
            .iter_mut()
            .for_each(|clock| map_clock_positions(clock, positions));
    }
}

fn map_date_positions(date: &mut OrgDate, positions: &PositionMap) {
    date.start = positions.byte_to_utf16(date.start);
    date.end = positions.byte_to_utf16(date.end);
}

fn map_clock_positions(clock: &mut ClockEntry, positions: &PositionMap) {
    clock.start = positions.byte_to_utf16(clock.start);
    clock.end = positions.byte_to_utf16(clock.end);
}

fn append_optional_fields(node: &OrgNode, value: &mut Map<String, Value>) {
    append_option(
        value,
        "value",
        node.value.as_ref().map(|node_value| json!(node_value)),
    );
    append_option(value, "level", node.level.map(|level| json!(level)));
    append_option(value, "ordered", node.ordered.map(|ordered| json!(ordered)));
    append_option(value, "checked", node.checked.map(|checked| json!(checked)));

    if let Some(properties) = &node.properties
        && !properties.is_empty()
    {
        value.insert("properties".to_string(), json!(properties));
    }
    if let Some(link_type) = node.link_type {
        value.insert("meta".to_string(), json!({ "linkType": link_type }));
    }
}

fn append_option(value: &mut Map<String, Value>, field_name: &str, field_value: Option<Value>) {
    if let Some(json_value) = field_value {
        value.insert(field_name.to_string(), json_value);
    }
}
