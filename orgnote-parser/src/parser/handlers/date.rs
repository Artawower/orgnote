use crate::meta::timestamp::is_org_timestamp;
use crate::parser::{builder::AstBuilder, context::ParseContext};
use crate::tokenizer::token::{Token, TokenKind};
use crate::types::{node::NodeId, node::OrgNode, node_type::NodeType};

pub fn is_date_string(value: &str) -> bool {
    let value = value.trim();
    looks_like_date(value) && is_org_timestamp(value)
}

/// True when `token` opens a timestamp that `try_parse_date` would accept.
pub fn starts_date(builder: &AstBuilder, token: &Token) -> bool {
    let closing = match token.kind {
        TokenKind::AngleOpen => '>',
        TokenKind::OpenBracket => ']',
        _ => return false,
    };
    builder
        .find_closing(token.start, closing)
        .is_some_and(|end| is_date_string(builder.input_slice(token.start, end)))
}

pub fn try_parse_date(
    builder: &mut AstBuilder,
    _ctx: &mut ParseContext,
    token: &Token,
) -> Option<NodeId> {
    match token.kind {
        TokenKind::AngleOpen => parse_active_or_range(builder, token.start),
        TokenKind::OpenBracket => parse_inactive(builder, token.start),
        _ => None,
    }
}

pub fn parse_active_or_range(builder: &mut AstBuilder, start: usize) -> Option<NodeId> {
    let first_end = builder.find_closing(start, '>')?;
    let first_raw = builder.input_slice(start, first_end);
    if !is_date_string(first_raw) {
        return None;
    }

    if let Some(range_id) = parse_range(builder, start, first_end) {
        return Some(range_id);
    }

    Some(build_date(builder, start, first_end))
}

pub fn parse_inactive(builder: &mut AstBuilder, start: usize) -> Option<NodeId> {
    let end = builder.find_closing(start, ']')?;
    let raw = builder.input_slice(start, end);
    if !is_date_string(raw) {
        return None;
    }
    // Check for inactive date range: [d1]--[d2]
    if let Some(range_id) = parse_inactive_range(builder, start, end) {
        return Some(range_id);
    }
    Some(build_date(builder, start, end))
}

fn parse_inactive_range(
    builder: &mut AstBuilder,
    first_start: usize,
    first_end: usize,
) -> Option<NodeId> {
    // After the first ']', check for '--['
    let after = builder.input_slice(first_end, first_end + 3);
    if after != "--[" {
        return None;
    }
    let second_start = first_end + 2; // position of second '['
    let second_end = builder.find_closing(second_start, ']')?;
    let second_raw = builder.input_slice(second_start, second_end);
    if !is_date_string(second_raw) {
        return None;
    }
    let range_id = builder
        .arena
        .alloc(OrgNode::new(NodeType::DateRange, first_start, second_end));
    let first_id = build_date(builder, first_start, first_end);
    builder.arena.append_child(range_id, first_id);
    // Operator "--" between dates
    let dash_id = make_op_node(builder, first_end, first_end + 2, "--");
    builder.arena.append_child(range_id, dash_id);
    let second_id = build_date(builder, second_start, second_end);
    builder.arena.append_child(range_id, second_id);
    Some(range_id)
}

fn parse_range(builder: &mut AstBuilder, first_start: usize, first_end: usize) -> Option<NodeId> {
    let second_start = first_end + 2;
    if builder.input_slice(first_end, second_start) != "--" {
        return None;
    }

    let second_end = builder.find_closing(second_start, '>')?;
    let second_raw = builder.input_slice(second_start, second_end);
    if !is_date_string(second_raw) {
        return None;
    }

    let range_id = builder
        .arena
        .alloc(OrgNode::new(NodeType::DateRange, first_start, second_end));
    let first_id = build_date(builder, first_start, first_end);
    builder.arena.append_child(range_id, first_id);
    // Operator "--" between dates (JS structure)
    let dash_start = first_end; // position of first '-'
    let dash_id = make_op_node(builder, dash_start, dash_start + 2, "--");
    builder.arena.append_child(range_id, dash_id);
    let second_id = build_date(builder, second_start, second_end);
    builder.arena.append_child(range_id, second_id);
    Some(range_id)
}

fn build_date(builder: &mut AstBuilder, start: usize, end: usize) -> NodeId {
    // JS structure: date { operator open + text content + operator close }
    // `start` = position of opening '<' or '[', `end` = position AFTER closing '>' or ']'
    let date_id = builder
        .arena
        .alloc(OrgNode::new(NodeType::Date, start, end));

    // Opening operator ('<' or '[')
    let open_ch = builder.input_slice(start, start + 1).to_string();
    let op_open = make_op_node(builder, start, start + 1, &open_ch);
    builder.arena.append_child(date_id, op_open);

    // Text content (between brackets)
    let content = builder.input_slice(start + 1, end - 1).to_string();
    if !content.is_empty() {
        let mut text_node = OrgNode::new(NodeType::Text, start + 1, end - 1);
        text_node.value = Some(content);
        let text_id = builder.arena.alloc(text_node);
        builder.arena.append_child(date_id, text_id);
    }

    // Closing operator ('>' or ']')
    let close_ch = builder.input_slice(end - 1, end).to_string();
    let op_close = make_op_node(builder, end - 1, end, &close_ch);
    builder.arena.append_child(date_id, op_close);

    date_id
}

fn make_op_node(builder: &mut AstBuilder, start: usize, end: usize, value: &str) -> NodeId {
    let mut n = OrgNode::new(NodeType::Operator, start, end);
    n.value = Some(value.to_string());
    builder.arena.alloc(n)
}

fn looks_like_date(value: &str) -> bool {
    (value.starts_with('<') || value.starts_with('['))
        && (value.ends_with('>') || value.ends_with(']'))
        && value.len() >= 12
        && value
            .get(1..5)
            .is_some_and(|year| year.bytes().all(|byte| byte.is_ascii_digit()))
}
