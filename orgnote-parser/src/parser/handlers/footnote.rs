/// Footnote definition handler.
///
/// Org-mode spec: a footnote definition is a greater element that starts at
/// column 0 with `[fn:LABEL]` followed by its content on the same and/or
/// subsequent lines.  It ends at the next blank line, another footnote
/// definition, or a headline.
///
/// Example:
///   [fn:1] The definition text.
///   [fn:note] Another definition.
///
/// Structure produced:
///   (footnoteDefinition [S-E] :label "1"
///     (operator [S-S+1] "[")
///     (text [S+1-S+4] "fn:")
///     (text [S+4-S+5] "1")
///     (operator [S+5-S+6] "]")
///     ... inline content of the definition ...
///   )
use crate::parser::builder::AstBuilder;
use crate::parser::context::ParseContext;
use crate::tokenizer::token::Token;
use crate::types::{node::NodeId, node::OrgNode, node_type::NodeType};

/// Attempt to begin a footnote definition.
///
/// Called when `[` is seen at line-start.  Peeks ahead to confirm the pattern
/// `[fn:LABEL]` where LABEL is non-empty alphanumeric/dash/underscore.
///
/// Returns `Some(node_id)` and advances the caller's cursor past the label
/// bracket (`]`), leaving the definition body to be parsed by subsequent
/// tokens accumulated into the footnote definition container.
///
/// The `skip_tokens` return value tells the parser how many tokens past the
/// current `[` have been consumed.
pub struct FootnoteDefStart {
    pub node_id: NodeId,
    /// Number of *additional* tokens to skip (after the initial `[` token).
    pub skip: usize,
}

pub fn try_begin(
    builder: &mut AstBuilder,
    ctx: &mut ParseContext,
    token: &Token,
    tokens: &[Token],
    cursor: usize, // index of the token AFTER `[`
) -> Option<FootnoteDefStart> {
    // Only at line-start
    if !ctx.at_line_start {
        return None;
    }

    let start = token.start; // position of `[`
    let input_len = builder.input_len();
    let raw: String = builder.input_slice(start, input_len).to_string();

    if !raw.starts_with("[fn:") {
        return None;
    }

    // Find closing `]` that terminates the label bracket
    let close_bracket = raw.find(']')?;
    // Must not span lines
    if raw[..close_bracket].contains('\n') {
        return None;
    }
    // Trailing char after `]` must be whitespace, newline, or end-of-input (body follows)
    let after_close = &raw[close_bracket + 1..];
    if !after_close.is_empty() && !after_close.starts_with([' ', '\t', '\n']) {
        return None;
    }

    let label = &raw[4..close_bracket]; // between "fn:" and "]"
    // LABEL must be non-empty and alphanumeric/dash/underscore
    if label.is_empty()
        || !label
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
    {
        return None;
    }

    let bracket_end = start + close_bracket + 1; // position past `]`

    // Allocate the footnoteDefinition container (end will be updated at close)
    let def_id = builder.arena.alloc(OrgNode::new(
        NodeType::FootnoteDefinition,
        start,
        bracket_end,
    ));
    // Store label in properties
    builder
        .arena
        .get_mut(def_id)
        .properties
        .get_or_insert_default()
        .insert("label".to_string(), label.to_string());

    // Build child operator/text nodes for `[fn:LABEL]`
    let op_open = make_op(builder, start, start + 1, "[");
    builder.arena.append_child(def_id, op_open);
    let fn_text = make_text(builder, start + 1, start + 4, "fn:");
    builder.arena.append_child(def_id, fn_text);
    let label_text = make_text(builder, start + 4, start + 4 + label.len(), label);
    builder.arena.append_child(def_id, label_text);
    let op_close = make_op(builder, start + 4 + label.len(), bracket_end, "]");
    builder.arena.append_child(def_id, op_close);

    // Count how many tokens from `cursor` we consumed to get past `]`
    let skip = tokens_to_consume(tokens, cursor, bracket_end);

    // Mark context: we are inside a footnote definition container
    ctx.current_footnote_def = Some(def_id);

    Some(FootnoteDefStart {
        node_id: def_id,
        skip,
    })
}

/// Called when a footnote definition must be closed (blank line, headline,
/// another footnote def, EOF).  Seals the node's end position.
pub fn close(builder: &mut AstBuilder, ctx: &mut ParseContext, end: usize) {
    if let Some(def_id) = ctx.current_footnote_def.take() {
        builder.arena.get_mut(def_id).end = end;
    }
}

/// Route a token into the current footnote definition body.
/// Returns the node id to be appended, or None if swallowed.
pub fn route_to_body(
    builder: &mut AstBuilder,
    ctx: &ParseContext,
    token: &Token,
) -> Option<NodeId> {
    let def_id = ctx.current_footnote_def?;
    let mut text_node = OrgNode::new(NodeType::Text, token.start, token.end);
    text_node.value = Some(builder.input_slice(token.start, token.end).to_string());
    let id = builder.arena.alloc(text_node);
    builder.arena.append_child(def_id, id);
    None // already parented; don't re-attach at root
}

// ── helpers ───────────────────────────────────────────────────────────────

fn make_op(builder: &mut AstBuilder, start: usize, end: usize, value: &str) -> NodeId {
    let mut n = OrgNode::new(NodeType::Operator, start, end);
    n.value = Some(value.to_string());
    builder.arena.alloc(n)
}

fn make_text(builder: &mut AstBuilder, start: usize, end: usize, value: &str) -> NodeId {
    let mut n = OrgNode::new(NodeType::Text, start, end);
    n.value = Some(value.to_string());
    builder.arena.alloc(n)
}

fn tokens_to_consume(tokens: &[Token], cursor: usize, end: usize) -> usize {
    let mut i = cursor;
    while i < tokens.len() && tokens[i].start < end {
        i += 1;
    }
    i - cursor
}
