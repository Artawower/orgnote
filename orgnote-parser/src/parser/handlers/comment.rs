use crate::parser::{builder::AstBuilder, context::ParseContext};
use crate::tokenizer::token::{Token, TokenKind};
use crate::types::{node::NodeId, node::OrgNode, node_type::NodeType};

/// `#` at line start followed by whitespace → Comment node: operator `#` and
/// a text child that starts with the (already consumed) whitespace token.
pub fn begin(
    builder: &mut AstBuilder,
    ctx: &mut ParseContext,
    hash_token: &Token,
    space_token: &Token,
) -> Option<NodeId> {
    let comment_end = space_token.end;
    let id = builder.arena.alloc(OrgNode::new(
        NodeType::Comment,
        hash_token.start,
        comment_end,
    ));
    builder.attach_to_tree(ctx, id);

    // As in TS: operator `#`; the whitespace starts the comment text.
    let op_id = builder.create_operator_node("#", hash_token.start);
    builder.arena.append_child(id, op_id);
    let text_id = builder.create_text(&space_token.text, space_token.start);
    builder.arena.append_child(id, text_id);

    ctx.inside_comment = true;
    ctx.current_comment = Some(id);
    builder.save_last_node(id);
    Some(id)
}

/// Accumulate tokens into the comment's text child until NewLine.
pub fn route(builder: &mut AstBuilder, ctx: &ParseContext, token: &Token) -> Option<NodeId> {
    let comment_id = ctx.current_comment?;

    let last_child = builder.arena.get(comment_id).children.last().copied();
    if let Some(last_id) = last_child {
        let last = builder.arena.get_mut(last_id);
        if last.node_type == NodeType::Text {
            last.value.get_or_insert_default().push_str(&token.text);
            last.end = token.end;
            builder.arena.get_mut(comment_id).end = token.end;
            return Some(last_id);
        }
    }

    let mut n = OrgNode::new(NodeType::Text, token.start, token.end);
    n.value = Some(token.text.clone());
    let text_id = builder.arena.alloc(n);
    builder.arena.append_child(comment_id, text_id);
    builder.arena.get_mut(comment_id).end = token.end;
    Some(text_id)
}

/// Close the comment on NewLine.
pub fn end_of_line(ctx: &mut ParseContext) {
    ctx.inside_comment = false;
    ctx.current_comment = None;
}

/// True when `#` at line start should start a comment (next is space).
pub fn is_comment_start(next_kind: Option<TokenKind>) -> bool {
    next_kind == Some(TokenKind::Whitespace)
}
