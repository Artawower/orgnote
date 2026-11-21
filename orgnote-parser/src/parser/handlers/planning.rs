use crate::parser::{builder::AstBuilder, context::ParseContext};
use crate::tokenizer::token::Token;
use crate::types::{node::NodeId, node::OrgNode, node_type::NodeType};

pub const PLANNING_KEYWORDS: &[&str] = &["SCHEDULED:", "DEADLINE:", "CLOSED:"];

pub fn is_planning_keyword(text: &str) -> bool {
    PLANNING_KEYWORDS.contains(&text)
}

/// Create a `Planning` container with `PlanningKeyword` as its first child.
/// The caller must route subsequent same-line tokens (space + date) into the
/// planning node via `route_to_planning`, and close it on newline via
/// `close_planning`.
pub fn handle(builder: &mut AstBuilder, ctx: &mut ParseContext, token: &Token) -> Option<NodeId> {
    if !is_planning_keyword(&token.text) {
        return None;
    }

    let value = token.text.clone();
    let kw_end = token.start + value.len();

    // Create Planning container at the same start position.
    let planning_id = builder
        .arena
        .alloc(OrgNode::new(NodeType::Planning, token.start, kw_end));

    // Create PlanningKeyword child.
    let kw_node = OrgNode::new_with_value(NodeType::PlanningKeyword, token.start, kw_end, value);
    let kw_id = builder.arena.alloc(kw_node);
    builder.arena.append_child(planning_id, kw_id);

    ctx.current_planning = Some(planning_id);
    Some(planning_id)
}

/// A planning keyword outside the planning line (not directly under the
/// headline), as in TS: a plain `planningKeyword` node; its date stays
/// ordinary content.
pub fn standalone_keyword(builder: &mut AstBuilder, token: &Token) -> NodeId {
    let node = OrgNode::new_with_value(
        NodeType::PlanningKeyword,
        token.start,
        token.end,
        token.text.clone(),
    );
    builder.arena.alloc(node)
}

/// An indented planning line owns its indent, as in TS.
fn absorb_leading_indent(builder: &mut AstBuilder, planning_id: NodeId) {
    let Some(parent_id) = builder.arena.get(planning_id).parent else {
        return;
    };
    let Some(indent_id) = builder.take_preceding_indent(parent_id, planning_id) else {
        return;
    };
    let indent_start = builder.arena.get(indent_id).start;
    let planning = builder.arena.get_mut(planning_id);
    planning.start = indent_start;
    planning.children.insert(0, indent_id);
    builder.arena.get_mut(indent_id).parent = Some(planning_id);
}

/// Append a token's text into the current planning node as a text child
/// (or extend the last text child if it is adjacent).
pub fn route_to_planning(
    builder: &mut AstBuilder,
    ctx: &ParseContext,
    token: &Token,
) -> Option<NodeId> {
    let planning_id = ctx.current_planning?;

    // Extend last text child if adjacent, otherwise create new text node.
    let last_child = builder.arena.get(planning_id).children.last().copied();
    if let Some(last_id) = last_child {
        let last = builder.arena.get_mut(last_id);
        if last.node_type == NodeType::Text {
            last.value.get_or_insert_default().push_str(&token.text);
            last.end = token.end;
            builder.arena.get_mut(planning_id).end = token.end;
            return Some(last_id);
        }
    }

    let mut n = OrgNode::new(NodeType::Text, token.start, token.end);
    n.value = Some(token.text.clone());
    let text_id = builder.arena.alloc(n);
    builder.arena.append_child(planning_id, text_id);
    builder.arena.get_mut(planning_id).end = token.end;
    Some(text_id)
}

/// Attach a fully-parsed child node (e.g. a `Date`) into the current planning
/// node.  Used when date parsing yields a sub-tree rather than raw tokens.
pub fn attach_child(builder: &mut AstBuilder, ctx: &ParseContext, child_id: NodeId) {
    let Some(planning_id) = ctx.current_planning else {
        return;
    };
    let child_end = builder.arena.get(child_id).end;
    builder.arena.append_child(planning_id, child_id);
    builder.arena.get_mut(planning_id).end = child_end;
}

/// Close the current planning node and clear `ctx.current_planning`.
/// Before clearing, post-process the text children: any text node whose
/// value matches a planning keyword (e.g. " DEADLINE: ") is split so that
/// the keyword part becomes a `PlanningKeyword` node.
pub fn close(builder: &mut AstBuilder, ctx: &mut ParseContext) {
    if let Some(planning_id) = ctx.current_planning {
        absorb_leading_indent(builder, planning_id);
        split_inline_keywords(builder, planning_id);
    }
    ctx.current_planning = None;
}

/// Walk the children of `planning_id`; for each Text child that contains
/// an embedded planning keyword (e.g. " DEADLINE: "), split it into:
///   text(prefix) + PlanningKeyword + text(suffix)
fn split_inline_keywords(builder: &mut AstBuilder, planning_id: NodeId) {
    let children = builder.arena.get(planning_id).children.clone();
    let new_children = children
        .into_iter()
        .flat_map(|child_id| split_text_child(builder, child_id))
        .collect::<Vec<_>>();
    new_children
        .iter()
        .for_each(|&id| builder.arena.get_mut(id).parent = Some(planning_id));
    builder.arena.get_mut(planning_id).children = new_children;
}

/// Split a planning text child at every embedded keyword, in source order
/// (`SCHEDULED: DEADLINE: CLOSED: <d>` yields three keywords).
fn split_text_child(builder: &mut AstBuilder, child_id: NodeId) -> Vec<NodeId> {
    let child = builder.arena.get(child_id);
    let Some(text) = child.value.clone().filter(|_| child.is(NodeType::Text)) else {
        return vec![child_id];
    };
    let start = child.start;
    let segments = keyword_segments(&text);
    if segments.iter().all(|&(_, _, is_keyword)| !is_keyword) {
        return vec![child_id];
    }
    segments
        .into_iter()
        .map(|(from, to, is_keyword)| {
            let node_type = if is_keyword {
                NodeType::PlanningKeyword
            } else {
                NodeType::Text
            };
            let node = OrgNode::new_with_value(
                node_type,
                start + from,
                start + to,
                text[from..to].to_string(),
            );
            builder.arena.alloc(node)
        })
        .collect()
}

/// `(start, end, is_keyword)` segments covering `text`; a keyword starts the
/// text or follows whitespace.
fn keyword_segments(text: &str) -> Vec<(usize, usize, bool)> {
    let mut segments = Vec::new();
    let mut position = 0;
    while let Some((keyword_start, keyword_len)) = next_keyword(text, position) {
        if keyword_start > position {
            segments.push((position, keyword_start, false));
        }
        segments.push((keyword_start, keyword_start + keyword_len, true));
        position = keyword_start + keyword_len;
    }
    if position < text.len() {
        segments.push((position, text.len(), false));
    }
    segments
}

fn next_keyword(text: &str, from: usize) -> Option<(usize, usize)> {
    PLANNING_KEYWORDS
        .iter()
        .flat_map(|keyword| {
            text[from..]
                .match_indices(keyword)
                .map(move |(offset, _)| (from + offset, keyword.len()))
        })
        .filter(|&(index, _)| index == 0 || text[..index].ends_with(char::is_whitespace))
        .min_by_key(|&(index, _)| index)
}
