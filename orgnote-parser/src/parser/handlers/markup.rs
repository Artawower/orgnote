use crate::parser::{builder::AstBuilder, context::ParseContext};
use crate::tokenizer::token::{Token, TokenKind};
use crate::types::{node::NodeId, node::OrgNode, node_type::NodeType};

pub fn markup_node_type(kind: TokenKind) -> Option<NodeType> {
    match kind {
        TokenKind::Star => Some(NodeType::Bold),
        TokenKind::Slash => Some(NodeType::Italic),
        TokenKind::Underscore => Some(NodeType::Underline),
        TokenKind::Plus => Some(NodeType::StrikeThrough),
        TokenKind::Tilde => Some(NodeType::InlineCode),
        TokenKind::Equal => Some(NodeType::Verbatim),
        _ => None,
    }
}

/// Characters that can appear before an opening marker (org-syntax rule).
/// TODO: Phase N — extend to Unicode Po (Other Punctuation) category for
/// non-ASCII quotation marks («»„""—–) per org-syntax.html spec.
pub fn is_pre_border(character: char) -> bool {
    character.is_whitespace()
        || matches!(character, '-' | '(' | '{' | '\'' | '"' | ',' | ';')
        || character == '\n'
}

pub fn is_post_border(character: char) -> bool {
    character.is_whitespace()
        || matches!(
            character,
            '-' | ')' | '}' | '\'' | '"' | ',' | ';' | '.' | '!' | '?' | ':'
            // Also allow other markup closing markers as post-border
            // (org-mode allows nested markup like *Hello +world+*)
            | '*' | '+' | '/' | '_' | '~' | '=' | '$'
        )
        || character == '\n'
}

pub fn handle(
    builder: &mut AstBuilder,
    ctx: &mut ParseContext,
    token: &Token,
    prev_token_text: Option<&str>,
    next_token_text: Option<&str>,
) -> Option<NodeId> {
    let markup_type = markup_node_type(token.kind)?;

    if let Some(pos) = ctx
        .markup
        .stack
        .iter()
        .rposition(|(_, node_type)| *node_type == markup_type)
    {
        return try_close_markup(builder, ctx, token, pos, prev_token_text, next_token_text);
    }

    try_open_markup(
        builder,
        ctx,
        token,
        markup_type,
        prev_token_text,
        next_token_text,
    )
}

pub fn handle_end_of_line(builder: &mut AstBuilder, ctx: &mut ParseContext) {
    while let Some((node_id, _)) = ctx.markup.stack.pop() {
        unwind_to_unresolved(builder, node_id);
    }
    // Unclosed `~`/`=` became text; the next line is parsed normally.
    ctx.markup.inside_raw = false;
    ctx.markup.raw_node = None;
}

/// Markup contents are parsed like a fresh line: a marker right after the
/// opening marker of the innermost open markup (`+*bold*+`) may open.
fn follows_open_marker(builder: &AstBuilder, ctx: &ParseContext, token: &Token) -> bool {
    ctx.markup.stack.last().is_some_and(|&(open_id, _)| {
        let open = builder.arena.get(open_id);
        open.children.len() == 1 && open.end == token.start
    })
}

fn try_open_markup(
    builder: &mut AstBuilder,
    ctx: &mut ParseContext,
    token: &Token,
    markup_type: NodeType,
    prev_text: Option<&str>,
    next_text: Option<&str>,
) -> Option<NodeId> {
    let inside_raw = ctx
        .markup
        .stack
        .iter()
        .any(|(_, node_type)| matches!(node_type, NodeType::Verbatim | NodeType::InlineCode));
    if inside_raw {
        return None;
    }

    let prev_ok = prev_text
        .and_then(|text| text.chars().last())
        .map(is_pre_border)
        .unwrap_or(true)
        || follows_open_marker(builder, ctx, token);
    let next_ok = next_text
        .and_then(|text| text.chars().next())
        .map(|character| !character.is_whitespace())
        .unwrap_or(false);

    if !prev_ok || !next_ok {
        return None;
    }

    let node = OrgNode::new(markup_type, token.start, token.start + token.text.len());
    let node_id = builder.arena.alloc(node);
    let operator_id = builder.create_operator_node(&token.text, token.start);
    builder.arena.append_child(node_id, operator_id);
    ctx.markup.stack.push((node_id, markup_type));
    // Code (~) and Verbatim (=) capture raw content — all subsequent tokens
    // are merged as plain text until the closing marker.
    if matches!(markup_type, NodeType::InlineCode | NodeType::Verbatim) {
        ctx.markup.inside_raw = true;
        ctx.markup.raw_node = Some(node_id);
    }
    Some(node_id)
}

fn try_close_markup(
    builder: &mut AstBuilder,
    ctx: &mut ParseContext,
    token: &Token,
    stack_pos: usize,
    prev_text: Option<&str>,
    next_text: Option<&str>,
) -> Option<NodeId> {
    let prev_ok = prev_text
        .and_then(|text| text.chars().last())
        .map(|character| !character.is_whitespace())
        .unwrap_or(false);
    let next_ok = next_text
        .and_then(|text| text.chars().next())
        .map(is_post_border)
        .unwrap_or(true);

    if !prev_ok || !next_ok {
        return None;
    }

    while ctx.markup.stack.len() > stack_pos + 1 {
        let Some((inner_id, _)) = ctx.markup.stack.pop() else {
            break;
        };
        unwind_to_unresolved(builder, inner_id);
    }

    let (markup_id, markup_type) = ctx.markup.stack.remove(stack_pos);
    let close_op = builder.create_operator_node(&token.text, token.start);
    builder.arena.append_child(markup_id, close_op);
    builder.arena.get_mut(markup_id).end = token.start + token.text.len();
    // Clear raw markup flag when closing Code or Verbatim
    if matches!(markup_type, NodeType::InlineCode | NodeType::Verbatim) {
        ctx.markup.inside_raw = false;
        ctx.markup.raw_node = None;
    }
    Some(markup_id)
}

fn unwind_to_unresolved(builder: &mut AstBuilder, node_id: NodeId) {
    let raw = builder.arena.raw_value(node_id);
    // Calculate correct end position from raw text length
    let start = builder.arena.get(node_id).start;
    let end = start + raw.len();
    let node = builder.arena.get_mut(node_id);
    // Emit as Text (not Unresolved) to match JS behavior — unclosed markup = plain text
    node.node_type = NodeType::Text;
    node.value = Some(raw.clone());
    node.end = end;
    node.children.clear();
    node.title = None;
    node.section = None;

    // If the previous sibling in the same parent is also a text node, merge into it
    // and remove this node.  This collapses "text A" + "text B" → "text AB".
    let parent_id = builder.arena.get(node_id).parent;
    if let Some(pid) = parent_id {
        let siblings = builder.arena.get(pid).children.clone();
        let pos = siblings.iter().position(|&id| id == node_id);
        if let Some(idx) = pos
            && idx > 0
        {
            let prev_id = siblings[idx - 1];
            if builder.arena.get(prev_id).is(NodeType::Text) {
                // Merge: append raw text to prev node, extend its range
                {
                    let prev = builder.arena.get_mut(prev_id);
                    if let Some(v) = prev.value.as_mut() {
                        v.push_str(&raw);
                    }
                    prev.end = end;
                }
                // Remove node_id from parent's children list
                builder
                    .arena
                    .get_mut(pid)
                    .children
                    .retain(|&id| id != node_id);
                // Update builder's last_node so subsequent tokens merge correctly
                builder.save_last_node(prev_id);
            }
        }
    }
}
