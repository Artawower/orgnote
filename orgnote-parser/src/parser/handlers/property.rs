use crate::parser::builder::AstBuilder;
use crate::types::{node::NodeId, node::OrgNode, node_type::NodeType};

/// A line-start `:NAME:` line: the marker (`:NAME:` plus its separator, or a
/// blank tail) and the raw rest of the line.
pub struct PropertyLine<'a> {
    pub name: &'a str,
    pub start: usize,
    pub marker: &'a str,
    pub value: &'a str,
}

/// Build a `property` node whose text leaves cover the whole line. Entries
/// with a value also carry the derived `key`/`value` properties.
pub fn create(builder: &mut AstBuilder, line: &PropertyLine) -> NodeId {
    let value_start = line.start + line.marker.len();
    let mut property = OrgNode::new(
        NodeType::Property,
        line.start,
        value_start + line.value.len(),
    );
    if !line.value.is_empty() {
        let properties = property.properties.get_or_insert_default();
        properties.insert("key".to_string(), line.name.to_string());
        properties.insert("value".to_string(), line.value.trim().to_string());
    }
    let property_id = builder.arena.alloc(property);
    let marker_id = builder.create_text(line.marker, line.start);
    builder.arena.append_child(property_id, marker_id);
    if !line.value.is_empty() {
        let value_id = builder.create_text(line.value, value_start);
        builder.arena.append_child(property_id, value_id);
    }
    property_id
}

/// Length of the property marker tail: one space or tab before a value, or the
/// whole blank rest of the line (trailing spaces, `\r`), as in the TS parser.
pub fn separator_len(rest: &str) -> usize {
    if rest.trim().is_empty() {
        return rest.len();
    }
    rest.chars()
        .next()
        .filter(|c| matches!(c, ' ' | '\t'))
        .map_or(0, char::len_utf8)
}
