use crate::parser::{builder::AstBuilder, context::ParseContext};
use crate::tokenizer::token::Token;
use crate::types::{node::NodeId, node::OrgNode, node_type::NodeType};

pub const CLOCK_KEYWORD: &str = "CLOCK:";

/// The caller joins `CLOCK` with a following `:` token; a bare `CLOCK` is text.
pub fn is_clock_keyword(text: &str) -> bool {
    text == CLOCK_KEYWORD
}

pub fn handle(builder: &mut AstBuilder, ctx: &mut ParseContext, token: &Token) -> Option<NodeId> {
    if !is_clock_keyword(&token.text) {
        return None;
    }

    let value = token.text.clone();
    let keyword_end = token.start + value.len();
    let clock_id = builder
        .arena
        .alloc(OrgNode::new(NodeType::Clock, token.start, keyword_end));
    let keyword = OrgNode::new_with_value(NodeType::ClockKeyword, token.start, keyword_end, value);
    let keyword_id = builder.arena.alloc(keyword);
    builder.arena.append_child(clock_id, keyword_id);
    ctx.current_clock = Some(clock_id);
    Some(clock_id)
}

pub fn route_token(builder: &mut AstBuilder, ctx: &ParseContext, token: &Token) -> Option<NodeId> {
    let clock_id = ctx.current_clock?;
    let text_id = builder.arena.alloc(OrgNode::new_with_value(
        NodeType::Text,
        token.start,
        token.end,
        token.text.clone(),
    ));
    builder.arena.append_child(clock_id, text_id);
    builder.arena.get_mut(clock_id).end = token.end;
    Some(text_id)
}

pub fn attach_child(builder: &mut AstBuilder, ctx: &ParseContext, child_id: NodeId) {
    let Some(clock_id) = ctx.current_clock else {
        return;
    };
    let child_end = builder.arena.get(child_id).end;
    builder.arena.append_child(clock_id, child_id);
    builder.arena.get_mut(clock_id).end = child_end;
}

pub fn close(builder: &mut AstBuilder, ctx: &mut ParseContext) {
    if let Some(clock_id) = ctx.current_clock {
        wrap_duration(builder, clock_id);
    }
    ctx.current_clock = None;
}

fn wrap_duration(builder: &mut AstBuilder, clock_id: NodeId) {
    let children = builder.arena.get(clock_id).children.clone();
    let Some(date_index) = children.iter().rposition(|child| {
        matches!(
            builder.arena.get(*child).node_type,
            NodeType::Date | NodeType::DateRange
        )
    }) else {
        return;
    };
    let duration_nodes = &children[date_index + 1..];
    let combined = duration_nodes
        .iter()
        .filter_map(|child| builder.arena.get(*child).value.as_deref())
        .collect::<String>();
    let Some((operator, duration)) = split_duration(&combined) else {
        return;
    };
    let Some(first) = duration_nodes.first().copied() else {
        return;
    };
    let Some(last) = duration_nodes.last().copied() else {
        return;
    };
    let start = builder.arena.get(first).start;
    let end = builder.arena.get(last).end;
    builder
        .arena
        .get_mut(clock_id)
        .children
        .truncate(date_index + 1);

    let duration_id = builder
        .arena
        .alloc(OrgNode::new(NodeType::ClockDuration, start, end));
    let operator_id = builder.create_operator_node(operator, start);
    let text_id = builder.create_text(duration, start + operator.len());
    builder.arena.append_child(duration_id, operator_id);
    builder.arena.append_child(duration_id, text_id);
    builder.arena.append_child(clock_id, duration_id);
}

fn split_duration(value: &str) -> Option<(&str, &str)> {
    let arrow = value.find("=>")?;
    let duration_start =
        value[arrow + 2..].find(|character: char| !character.is_whitespace())? + arrow + 2;
    let duration = &value[duration_start..];
    let (hours, minutes) = duration.split_once(':')?;
    if hours.is_empty()
        || minutes.len() != 2
        || !hours.bytes().all(|byte| byte.is_ascii_digit())
        || !minutes.bytes().all(|byte| byte.is_ascii_digit())
    {
        return None;
    }
    Some((&value[..duration_start], duration))
}
