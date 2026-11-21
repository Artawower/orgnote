use std::collections::BTreeMap;

use super::node_type::NodeType;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub struct NodeId(pub usize);

#[derive(Debug, Clone)]
pub struct OrgNode {
    pub node_type: NodeType,
    pub start: usize,
    pub end: usize,
    pub value: Option<String>,
    pub children: Vec<NodeId>,
    pub parent: Option<NodeId>,
    pub title: Option<NodeId>,
    pub section: Option<NodeId>,
    pub level: Option<usize>,
    pub ordered: Option<bool>,
    pub checked: Option<bool>,
    pub properties: Option<BTreeMap<String, String>>,
    /// `meta.linkType` of a `link` node, as in TS.
    pub link_type: Option<&'static str>,
}

impl OrgNode {
    pub fn new(node_type: NodeType, start: usize, end: usize) -> Self {
        Self {
            node_type,
            start,
            end,
            value: None,
            children: Vec::new(),
            parent: None,
            title: None,
            section: None,
            level: None,
            ordered: None,
            checked: None,
            properties: None,
            link_type: None,
        }
    }

    pub fn new_with_value(node_type: NodeType, start: usize, end: usize, value: String) -> Self {
        Self {
            value: Some(value),
            ..Self::new(node_type, start, end)
        }
    }

    pub fn length(&self) -> usize {
        self.end - self.start
    }

    pub fn is(&self, node_type: NodeType) -> bool {
        self.node_type == node_type
    }
}
