use crate::types::{arena::Arena, node::NodeId, node::OrgNode};

pub fn to_sexp(arena: &Arena) -> String {
    render_node(arena, arena.root_id(), 0)
}

fn render_node(arena: &Arena, node_id: NodeId, indent: usize) -> String {
    let node = arena.get(node_id);

    if can_render_compact(arena, node) {
        return render_compact(arena, node);
    }

    let mut output = render_opening(node);
    append_multiline_children(arena, node, indent, &mut output);
    output.push(')');
    output
}

fn render_opening(node: &OrgNode) -> String {
    let mut opening = format!("({}", node.node_type.as_str());
    opening.push_str(&format!(" [{}-{}]", node.start, node.end));
    append_attributes(node, &mut opening);
    append_value(node, &mut opening);
    opening
}

fn append_attributes(node: &OrgNode, output: &mut String) {
    if let Some(level) = node.level {
        output.push_str(&format!(" :level {level}"));
    }

    if let Some(ordered) = node.ordered {
        output.push_str(&format!(" :ordered {ordered}"));
    }

    if let Some(checked) = node.checked {
        output.push_str(&format!(" :checked {checked}"));
    }

    if let Some(properties) = &node.properties {
        properties.iter().for_each(|(key, value)| {
            output.push_str(&format!(" :{key} {}", quote(value)));
        });
    }
}

fn append_value(node: &OrgNode, output: &mut String) {
    if let Some(value) = &node.value {
        output.push(' ');
        output.push_str(&quote(value));
    }
}

fn append_multiline_children(arena: &Arena, node: &OrgNode, indent: usize, output: &mut String) {
    render_child_ids(node)
        .into_iter()
        .map(|child_id| render_indented_child(arena, child_id, indent))
        .for_each(|child| output.push_str(&child));
}

fn render_indented_child(arena: &Arena, node_id: NodeId, indent: usize) -> String {
    format!(
        "\n{}{}",
        " ".repeat(indent + 2),
        render_node(arena, node_id, indent + 2)
    )
}

fn render_child_ids(node: &OrgNode) -> Vec<NodeId> {
    node.children
        .iter()
        .copied()
        .filter(|child_id| Some(*child_id) != node.title && Some(*child_id) != node.section)
        .chain(node.title)
        .chain(node.section)
        .collect()
}

fn can_render_compact(arena: &Arena, node: &OrgNode) -> bool {
    if node.children.is_empty() {
        return true;
    }

    node.value.is_none()
        && node.level.is_none()
        && node.ordered.is_none()
        && node.checked.is_none()
        && node.title.is_none()
        && node.section.is_none()
        && node
            .children
            .iter()
            .all(|child_id| is_compact_leaf(arena.get(*child_id)))
}

fn is_compact_leaf(node: &OrgNode) -> bool {
    node.children.is_empty() && node.title.is_none() && node.section.is_none()
}

fn render_compact(arena: &Arena, node: &OrgNode) -> String {
    let mut output = render_opening(node);
    node.children
        .iter()
        .map(|child_id| render_compact(arena, arena.get(*child_id)))
        .for_each(|child| {
            output.push(' ');
            output.push_str(&child);
        });
    output.push(')');
    output
}

fn quote(value: &str) -> String {
    serde_json::to_string(value).unwrap_or_else(|_| "\"\"".to_string())
}
