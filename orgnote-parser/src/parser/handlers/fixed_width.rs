use crate::parser::{builder::AstBuilder, context::ParseContext};
use crate::tokenizer::token::Token;
use crate::types::{node::NodeId, node::OrgNode, node_type::NodeType};

/// `: ` at line start → FixedWidth node with `": "` operator.
/// The caller must have already consumed the following Whitespace token.
pub fn begin(
    builder: &mut AstBuilder,
    ctx: &mut ParseContext,
    colon_start: usize,
    space_end: usize,
) -> Option<NodeId> {
    let id = builder
        .arena
        .alloc(OrgNode::new(NodeType::FixedWidth, colon_start, space_end));
    builder.attach_to_tree(ctx, id);

    // `:` and its whitespace as one operator, exactly as in the source.
    let marker = builder.input_slice(colon_start, space_end).to_string();
    let op_id = builder.create_operator_node(&marker, colon_start);
    builder.arena.append_child(id, op_id);

    ctx.inside_fixed_width = true;
    ctx.current_fixed_width = Some(id);
    builder.save_last_node(id);
    Some(id)
}

/// Accumulate a token into the fixed-width text content.
pub fn route(builder: &mut AstBuilder, ctx: &ParseContext, token: &Token) -> Option<NodeId> {
    let fw_id = ctx.current_fixed_width?;

    let last_child = builder.arena.get(fw_id).children.last().copied();
    if let Some(last_id) = last_child {
        let last = builder.arena.get_mut(last_id);
        if last.node_type == NodeType::Text {
            last.value.get_or_insert_default().push_str(&token.text);
            last.end = token.end;
            builder.arena.get_mut(fw_id).end = token.end;
            return Some(last_id);
        }
    }

    let mut n = OrgNode::new(NodeType::Text, token.start, token.end);
    n.value = Some(token.text.clone());
    let text_id = builder.arena.alloc(n);
    builder.arena.append_child(fw_id, text_id);
    builder.arena.get_mut(fw_id).end = token.end;
    Some(text_id)
}

/// Close fixed-width on NewLine.
pub fn end_of_line(ctx: &mut ParseContext) {
    ctx.inside_fixed_width = false;
    ctx.current_fixed_width = None;
}
