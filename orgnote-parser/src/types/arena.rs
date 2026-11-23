use super::{node::NodeId, node::OrgNode, node_type::NodeType};
use crate::meta::types::MetaInfo;
use crate::tools::{json, sexp};

pub struct Arena {
    pub meta: MetaInfo,
    /// Nesting levels above this tree when it is the body of a block in
    /// another document (see `parser::nesting`).
    pub nesting_base: usize,
    nodes: Vec<OrgNode>,
}

impl Arena {
    pub fn new() -> Self {
        let mut arena = Self {
            nodes: Vec::new(),
            meta: MetaInfo::default(),
            nesting_base: 0,
        };
        arena.nodes.push(OrgNode::new(NodeType::Root, 0, 0));
        arena
    }

    pub fn alloc(&mut self, node: OrgNode) -> NodeId {
        let node_id = NodeId(self.nodes.len());
        self.nodes.push(node);
        node_id
    }

    pub fn get(&self, id: NodeId) -> &OrgNode {
        debug_assert!(
            id.0 < self.nodes.len(),
            "NodeId({}) out of bounds (len={})",
            id.0,
            self.nodes.len()
        );
        &self.nodes[id.0]
    }

    pub fn get_mut(&mut self, id: NodeId) -> &mut OrgNode {
        debug_assert!(
            id.0 < self.nodes.len(),
            "NodeId({}) out of bounds (len={})",
            id.0,
            self.nodes.len()
        );
        &mut self.nodes[id.0]
    }

    pub fn root_id(&self) -> NodeId {
        NodeId(0)
    }

    pub fn root(&self) -> &OrgNode {
        &self.nodes[0]
    }

    pub fn root_mut(&mut self) -> &mut OrgNode {
        &mut self.nodes[0]
    }

    /// Source text of a node: its value, or its children's raw values in
    /// order (TS `rawValue`).
    pub fn raw_value(&self, id: NodeId) -> String {
        let node = self.get(id);
        if node.children.is_empty() {
            return node.value.clone().unwrap_or_default();
        }
        node.children
            .iter()
            .map(|&child| self.raw_value(child))
            .collect()
    }

    /// Children other than the node's `title` and `section`, which are also
    /// stored in `children`. Traversal and serialization share this rule.
    pub fn plain_children(&self, id: NodeId) -> impl Iterator<Item = NodeId> + '_ {
        let node = self.get(id);
        node.children
            .iter()
            .copied()
            .filter(move |&child| Some(child) != node.title && Some(child) != node.section)
    }

    pub fn append_child(&mut self, parent: NodeId, child: NodeId) {
        if self.nodes[child.0].parent == Some(parent) {
            return;
        }
        self.nodes[parent.0].children.push(child);
        self.nodes[child.0].parent = Some(parent);
    }

    pub fn len(&self) -> usize {
        self.nodes.len()
    }

    pub fn is_empty(&self) -> bool {
        self.nodes.is_empty()
    }

    pub fn to_sexp(&self) -> String {
        sexp::to_sexp(self)
    }

    pub fn to_json(&self) -> serde_json::Value {
        json::serialize(self)
    }

    pub fn to_json_utf16(&self, text: &str) -> serde_json::Value {
        json::serialize_utf16(self, text)
    }
}

impl Default for Arena {
    fn default() -> Self {
        Self::new()
    }
}
