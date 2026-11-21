use crate::parser::{builder::AstBuilder, context::ParseContext};
use crate::tokenizer::token::Token;
use crate::types::{node::NodeId, node::OrgNode, node_type::NodeType};

/// A row is a delimiter (hline): must contain at least one `-` or `=`,
/// and consist only of `-`, `=`, `+`, `|`, `:`, ` `.
pub fn is_delimiter_row(after_pipe: &str) -> bool {
    let s = after_pipe.trim();
    if s.is_empty() {
        return false;
    }
    let has_rule_char = s.chars().any(|c| c == '-' || c == '=');
    has_rule_char
        && s.chars()
            .all(|c| matches!(c, '-' | '=' | '+' | '|' | ':' | ' '))
}

/// Return the active Table, or create one attached to `ctx.last_section` (or root).
pub fn get_or_create_table(
    builder: &mut AstBuilder,
    ctx: &mut ParseContext,
    start: usize,
) -> NodeId {
    if let Some(table_id) = ctx.table.current_table {
        return table_id;
    }
    let table_id = builder
        .arena
        .alloc(OrgNode::new(NodeType::Table, start, start));
    let parent_id = ctx.last_section.unwrap_or_else(|| builder.arena.root_id());
    builder.arena.append_child(parent_id, table_id);
    ctx.table.current_table = Some(table_id);
    ctx.table.inside = true;
    table_id
}

/// Begin a new `TableRow` for `pipe_token` (the opening `|`).
/// Creates the table if absent. Returns the row NodeId.
pub fn begin_row(builder: &mut AstBuilder, ctx: &mut ParseContext, pipe_token: &Token) -> NodeId {
    let table_id = get_or_create_table(builder, ctx, pipe_token.start);

    let row_id = builder.arena.alloc(OrgNode::new(
        NodeType::TableRow,
        pipe_token.start,
        pipe_token.end,
    ));
    builder.arena.append_child(table_id, row_id);

    // Opening `|` as Operator child of row
    let op_id = builder.create_operator_node(&pipe_token.text, pipe_token.start);
    builder.arena.append_child(row_id, op_id);

    builder.arena.get_mut(table_id).end = pipe_token.end;
    ctx.table.current_row = Some(row_id);
    row_id
}

/// An indented row owns its indent, as in TS: move it into the table right
/// before the row (the table then starts at the indent of its first row).
pub fn adopt_row_indent(builder: &mut AstBuilder, indent_id: NodeId, row_id: NodeId) {
    let Some(table_id) = builder.arena.get(row_id).parent else {
        return;
    };
    if let Some(parent_id) = builder.arena.get(indent_id).parent {
        builder
            .arena
            .get_mut(parent_id)
            .children
            .retain(|&id| id != indent_id);
    }
    let indent_start = builder.arena.get(indent_id).start;
    let table = builder.arena.get_mut(table_id);
    let index = table
        .children
        .iter()
        .position(|&id| id == row_id)
        .unwrap_or(0);
    table.children.insert(index, indent_id);
    if index == 0 {
        table.start = indent_start;
    }
    builder.arena.get_mut(indent_id).parent = Some(table_id);
}

/// Handle a `|` separator inside an existing row:
/// closes the current cell and emits an Operator.
pub fn handle_pipe(builder: &mut AstBuilder, ctx: &mut ParseContext, pipe_token: &Token) {
    if let Some(cell_id) = ctx.table.current_cell {
        builder.arena.get_mut(cell_id).end = pipe_token.start;
    }
    ctx.table.current_cell = None;
    ctx.table.inside_cell = false;

    let Some(row_id) = ctx.table.current_row else {
        return;
    };
    let op_id = builder.create_operator_node(&pipe_token.text, pipe_token.start);
    builder.arena.append_child(row_id, op_id);
    builder.arena.get_mut(row_id).end = pipe_token.end;
    if let Some(table_id) = ctx.table.current_table {
        builder.arena.get_mut(table_id).end = pipe_token.end;
    }
}

/// Open a new `TableCell` after a `|` operator.
/// Returns the cell NodeId so the caller can save it as `last_node`.
pub fn open_cell(builder: &mut AstBuilder, ctx: &mut ParseContext, start: usize) -> NodeId {
    let row_id = ctx
        .table
        .current_row
        .expect("open_cell called outside a table row");
    let cell_id = builder
        .arena
        .alloc(OrgNode::new(NodeType::TableCell, start, start));
    builder.arena.append_child(row_id, cell_id);
    ctx.table.current_cell = Some(cell_id);
    ctx.table.inside_cell = true;
    cell_id
}

/// Close the current row at `newline_start`.
pub fn end_row(builder: &mut AstBuilder, ctx: &mut ParseContext, newline_start: usize) {
    if let Some(cell_id) = ctx.table.current_cell {
        builder.arena.get_mut(cell_id).end = newline_start;
    }
    if let Some(row_id) = ctx.table.current_row {
        builder.arena.get_mut(row_id).end = newline_start;
    }
    ctx.table.current_cell = None;
    ctx.table.inside_cell = false;
    ctx.table.current_row = None;
}

/// Create a `TableDelimiter` leaf node (e.g. `|---+---|`).
pub fn create_delimiter(
    builder: &mut AstBuilder,
    ctx: &mut ParseContext,
    raw: &str,
    start: usize,
    end: usize,
) -> NodeId {
    let table_id = get_or_create_table(builder, ctx, start);
    let mut node = OrgNode::new(NodeType::TableDelimiter, start, end);
    node.value = Some(raw.to_string());
    let delim_id = builder.arena.alloc(node);
    builder.arena.append_child(table_id, delim_id);
    builder.arena.get_mut(table_id).end = end;
    ctx.table.current_row = None;
    ctx.table.current_cell = None;
    ctx.table.inside_cell = false;
    delim_id
}

/// Exit the table context (called when a non-table line begins).
pub fn exit(ctx: &mut ParseContext) {
    ctx.table.inside = false;
    ctx.table.current_table = None;
    ctx.table.current_row = None;
    ctx.table.current_cell = None;
    ctx.table.inside_cell = false;
}
