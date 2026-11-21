use crate::parser::{builder::AstBuilder, context::ParseContext};
use crate::tokenizer::token::{Token, TokenKind};
use crate::types::{config::ParserConfig, node::NodeId, node::OrgNode, node_type::NodeType};

/// Post-process a completed headline title: split a `[#X]` priority out of
/// its first text node and a trailing `:tag1:tag2:` list out of its text.
///
///   `* TODO [#A] Task *bold* :tag:` → … text " " priority text " Task " bold
///   text " " tagList …
pub fn finalize_title(builder: &mut AstBuilder, title_id: NodeId) {
    let first_text = builder
        .arena
        .get(title_id)
        .children
        .iter()
        .copied()
        .find(|&id| builder.arena.get(id).is(NodeType::Text));
    if let Some(text_id) = first_text {
        split_priority(builder, text_id);
    }
    extract_tag_list(builder, title_id);
}

/// Replace the title's trailing `:tag1:tag2:` with a tagList, found in the
/// title's raw text so tags split by inline objects (`:my_tag:`) still count.
fn extract_tag_list(builder: &mut AstBuilder, title_id: NodeId) {
    let children = builder.arena.get(title_id).children.clone();
    let content_len = children
        .iter()
        .position(|&id| builder.arena.get(id).is(NodeType::NewLine))
        .unwrap_or(children.len());
    let content = &children[..content_len];
    let Some(&first) = content.first() else {
        return;
    };
    let raw = content
        .iter()
        .map(|&id| builder.arena.raw_value(id))
        .collect::<String>();
    let Some(tags_offset) = tag_list_start(&raw) else {
        return;
    };
    let tags_start = builder.arena.get(first).start + tags_offset;
    let tags_raw = raw[tags_offset..].trim_end();
    let Some(index) = content
        .iter()
        .position(|&id| builder.arena.get(id).end > tags_start)
    else {
        return;
    };
    let straddling = builder.arena.get(content[index]);
    if straddling.start < tags_start && !straddling.is(NodeType::Text) {
        return;
    }
    let mut kept = content[..index].to_vec();
    kept.extend(text_before(builder, content[index], tags_start));
    kept.push(create_tag_list(builder, tags_raw, tags_start));
    let trailing = &raw[tags_offset + tags_raw.len()..];
    push_text(builder, &mut kept, trailing, tags_start + tags_raw.len());
    kept.extend_from_slice(&children[content_len..]);
    kept.iter()
        .for_each(|&id| builder.arena.get_mut(id).parent = Some(title_id));
    builder.arena.get_mut(title_id).children = kept;
}

/// The part of a text node before `position`, as a new text node.
fn text_before(builder: &mut AstBuilder, text_id: NodeId, position: usize) -> Option<NodeId> {
    let text = builder.arena.get(text_id);
    if text.start >= position {
        return None;
    }
    let prefix = text.value.as_deref()?[..position - text.start].to_string();
    let start = text.start;
    Some(builder.create_text(&prefix, start))
}

fn text_value(builder: &AstBuilder, text_id: NodeId) -> String {
    builder.arena.get(text_id).value.clone().unwrap_or_default()
}

/// Byte range of a leading `[#X]` (after optional spaces) in title text.
fn priority_range(raw: &str) -> Option<(usize, usize)> {
    let rest = raw.trim_start();
    let inner = rest.strip_prefix("[#")?;
    let close = inner.find(']')?;
    let content = &inner[..close];
    if content.is_empty() || !content.chars().all(char::is_alphanumeric) {
        return None;
    }
    let start = raw.len() - rest.len();
    Some((start, start + close + 3))
}

/// Replace a title text node that starts with `[#X]` by text, priority, text,
/// keeping every byte of the original text.
fn split_priority(builder: &mut AstBuilder, text_id: NodeId) {
    let raw = text_value(builder, text_id);
    let Some((start, end)) = priority_range(&raw) else {
        return;
    };
    let offset = builder.arena.get(text_id).start;
    let mut parts = Vec::new();
    push_text(builder, &mut parts, &raw[..start], offset);
    parts.push(create_priority(builder, &raw[start..end], offset + start));
    push_text(builder, &mut parts, &raw[end..], offset + end);
    replace_child(builder, text_id, parts);
}

fn push_text(builder: &mut AstBuilder, parts: &mut Vec<NodeId>, value: &str, start: usize) {
    if !value.is_empty() {
        parts.push(builder.create_text(value, start));
    }
}

/// `[#A]` → priority(operator "[", text "#A", operator "]").
fn create_priority(builder: &mut AstBuilder, raw: &str, start: usize) -> NodeId {
    let priority_id =
        builder
            .arena
            .alloc(OrgNode::new(NodeType::Priority, start, start + raw.len()));
    let parts = [
        builder.create_operator_node("[", start),
        builder.create_text(&raw[1..raw.len() - 1], start + 1),
        builder.create_operator_node("]", start + raw.len() - 1),
    ];
    parts
        .into_iter()
        .for_each(|id| builder.arena.append_child(priority_id, id));
    priority_id
}

/// `:tag1:tag2:` → tagList(operator ":", text "tag1", operator ":", …).
pub(crate) fn create_tag_list(builder: &mut AstBuilder, raw: &str, start: usize) -> NodeId {
    let list_id = builder
        .arena
        .alloc(OrgNode::new(NodeType::TagList, start, start + raw.len()));
    let mut offset = start;
    for (index, tag) in raw.split(':').enumerate() {
        if index > 0 {
            let colon = builder.create_operator_node(":", offset);
            builder.arena.append_child(list_id, colon);
            offset += 1;
        }
        if !tag.is_empty() {
            let text = builder.create_text(tag, offset);
            builder.arena.append_child(list_id, text);
            offset += tag.len();
        }
    }
    list_id
}

fn replace_child(builder: &mut AstBuilder, old_id: NodeId, parts: Vec<NodeId>) {
    let Some(parent_id) = builder.arena.get(old_id).parent else {
        return;
    };
    parts
        .iter()
        .for_each(|&id| builder.arena.get_mut(id).parent = Some(parent_id));
    let children = &mut builder.arena.get_mut(parent_id).children;
    if let Some(index) = children.iter().position(|&id| id == old_id) {
        children.splice(index..=index, parts);
    }
}

pub enum HeadlineState {
    Pending,
    Confirmed(NodeId),
    NotHeadline,
}

pub fn try_begin(
    _builder: &mut AstBuilder,
    ctx: &mut ParseContext,
    token: &Token,
) -> HeadlineState {
    if !ctx.at_line_start {
        return HeadlineState::NotHeadline;
    }

    ctx.pending_stars = Some((token.start, 1));
    HeadlineState::Pending
}

pub fn continue_pending(
    builder: &mut AstBuilder,
    ctx: &mut ParseContext,
    token: &Token,
) -> Option<NodeId> {
    let (start, count) = ctx.pending_stars?;

    match token.kind {
        TokenKind::Star => {
            ctx.pending_stars = Some((start, count + 1));
            None
        }
        TokenKind::Whitespace => {
            ctx.pending_stars = None;
            ctx.exit_list();
            ctx.inside_headline = true;
            let stars_with_space = format!("{} ", "*".repeat(count));
            let headline_id = builder.create_headline(&stars_with_space, start);
            builder.attach_to_tree(ctx, headline_id);
            builder.save_last_node(headline_id);
            Some(headline_id)
        }
        _ => {
            flush_pending_stars(builder, ctx);
            None
        }
    }
}

pub fn try_todo_keyword(
    builder: &mut AstBuilder,
    ctx: &ParseContext,
    config: &ParserConfig,
    token: &Token,
) -> Option<NodeId> {
    if !ctx.inside_headline || token.kind != TokenKind::Text {
        return None;
    }

    if !builder.arena.get(builder.last_node).is(NodeType::Headline) {
        return None;
    }

    if !config
        .todo_keywords
        .iter()
        .any(|keyword| keyword == &token.text)
    {
        return None;
    }

    let end = token.start + token.text.len();
    let mut node = OrgNode::new(NodeType::TodoKeyword, token.start, end);
    node.value = Some(token.text.clone());
    Some(builder.arena.alloc(node))
}

pub fn flush_pending_stars(builder: &mut AstBuilder, ctx: &mut ParseContext) {
    let Some((start, count)) = ctx.pending_stars.take() else {
        return;
    };

    (0..count).for_each(|index| {
        let star_id = builder.create_unresolved("*", start + index);
        builder.attach_to_tree(ctx, star_id);
        builder.save_last_node(star_id);
    });
    ctx.prev_token_text = Some("*".to_string());
}

/// Byte offset of a trailing `:tag1:tag2:` list, which must be the last
/// space-separated word of the title text.
pub(crate) fn tag_list_start(raw: &str) -> Option<usize> {
    let trimmed = raw.trim_end();
    let start = trimmed.rfind(' ').map_or(0, |space| space + 1);
    let tags = trimmed[start..].strip_prefix(':')?.strip_suffix(':')?;
    tags.split(':').all(is_valid_tag).then_some(start)
}

fn is_valid_tag(tag: &str) -> bool {
    !tag.is_empty()
        && tag
            .chars()
            .all(|c| c.is_alphanumeric() || matches!(c, '_' | '@' | '#' | '%'))
}
