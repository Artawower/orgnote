use crate::parser::builder::AstBuilder;
use crate::types::{node::NodeId, node::OrgNode, node_type::NodeType};

pub fn parse_single_bracket(builder: &mut AstBuilder, start: usize, end: usize) -> Option<NodeId> {
    let raw = builder.input_slice(start, end).to_string();
    let inner = raw.strip_prefix('[')?.strip_suffix(']')?;

    parse_checkbox(builder, start, end, inner)
        .or_else(|| parse_progress(builder, start, end, inner))
}

pub fn collect_inner_text(value: &str) -> &str {
    value
        .strip_prefix('[')
        .and_then(|text| text.strip_suffix(']'))
        .unwrap_or(value)
}

fn parse_checkbox(
    builder: &mut AstBuilder,
    start: usize,
    end: usize,
    inner: &str,
) -> Option<NodeId> {
    let checked = match inner {
        "x" | "X" => true,
        " " | "-" => false,
        _ => return None,
    };

    let mut node = OrgNode::new(NodeType::Checkbox, start, end);
    // The value is the source (`[X]` stays `[X]`); `checked` carries the state.
    node.value = Some(format!("[{inner}]"));
    node.checked = Some(checked);
    let checkbox_id = builder.arena.alloc(node);
    // As in TS: operator "[", text mark, operator "]".
    let parts = [
        builder.create_operator_node("[", start),
        builder.create_text(inner, start + 1),
        builder.create_operator_node("]", end - 1),
    ];
    parts
        .into_iter()
        .for_each(|id| builder.arena.append_child(checkbox_id, id));
    Some(checkbox_id)
}

/// Statistics cookie, as in TS: `[1/3]` → operator "[", text "1",
/// operator "/", text "3", operator "]"; `[50%]` → "[", "50", "%", "]".
fn parse_progress(
    builder: &mut AstBuilder,
    start: usize,
    end: usize,
    inner: &str,
) -> Option<NodeId> {
    let separator = progress_separator(inner)?;
    let progress_id = builder
        .arena
        .alloc(OrgNode::new(NodeType::Progress, start, end));
    let (left, rest) = inner.split_at(inner.find(separator).unwrap_or(inner.len()));
    let right = &rest[separator.len()..];
    let parts = [
        (NodeType::Operator, "["),
        (NodeType::Text, left),
        (NodeType::Operator, separator),
        (NodeType::Text, right),
        (NodeType::Operator, "]"),
    ];
    let mut offset = start;
    for (kind, value) in parts.into_iter().filter(|(_, value)| !value.is_empty()) {
        let id = if kind == NodeType::Text {
            builder.create_text(value, offset)
        } else {
            builder.create_operator_node(value, offset)
        };
        builder.arena.append_child(progress_id, id);
        offset += value.len();
    }
    Some(progress_id)
}

/// `/` for `N/M`, `%` for `N%`; Org cookies contain no spaces.
fn progress_separator(inner: &str) -> Option<&'static str> {
    if is_fraction_progress(inner) {
        return Some("/");
    }
    is_percent_progress(inner).then_some("%")
}

fn is_fraction_progress(value: &str) -> bool {
    let Some((left, right)) = value.split_once('/') else {
        return false;
    };

    !left.is_empty()
        && !right.is_empty()
        && left.chars().all(|character| character.is_ascii_digit())
        && right.chars().all(|character| character.is_ascii_digit())
}

fn is_percent_progress(value: &str) -> bool {
    let Some(number) = value.strip_suffix('%') else {
        return false;
    };

    !number.is_empty() && number.chars().all(|character| character.is_ascii_digit())
}
