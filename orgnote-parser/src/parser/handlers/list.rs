use crate::parser::nesting::can_nest_list_inside;
use crate::parser::{builder::AstBuilder, context::ParseContext};
use crate::types::{arena::Arena, node::NodeId, node::OrgNode, node_type::NodeType};

pub fn is_list_operator(text: &str) -> bool {
    if text == "- " || text == "+ " {
        return true;
    }

    text.strip_suffix(") ")
        .or_else(|| text.strip_suffix(". "))
        .is_some_and(|rest| {
            !rest.is_empty()
                && rest.starts_with(|character: char| character != '0')
                && rest.chars().all(|character| character.is_ascii_digit())
        })
}

pub fn is_ordered(operator: &str) -> bool {
    operator.trim_end().ends_with(['.', ')'])
}

pub fn is_list_operator_next(next_text: Option<&str>) -> bool {
    next_text.is_some_and(|text| {
        text.starts_with('-')
            || text.starts_with('+')
            || text
                .chars()
                .next()
                .is_some_and(|character| character.is_ascii_digit())
    })
}

pub fn handle(
    builder: &mut AstBuilder,
    ctx: &mut ParseContext,
    operator: &str,
    start: usize,
) -> NodeId {
    let indent_level = indent_level(ctx, builder);
    let ordered = is_ordered(operator);
    let item_start = ctx
        .list
        .next_indent_node
        .map(|id| builder.arena.get(id).start)
        .unwrap_or(start);
    let list_id = get_or_create_list(builder, ctx, indent_level, ordered, item_start);
    let title_id = create_list_item(
        builder,
        list_id,
        item_start,
        start + operator.len(),
        indent_level,
    );
    // The bullet's indent is the first title child, as in TS nested lists.
    if let Some(indent_id) = ctx.list.next_indent_node {
        builder.arena.append_child(title_id, indent_id);
    }
    let operator_id = builder.create_operator_node(operator, start);
    builder.arena.append_child(title_id, operator_id);
    ctx.reset_indent();
    ctx.list.inside_list_item = true;
    builder.save_last_node(title_id);
    title_id
}

/// At a blank line, as in Org: the following line decides, see
/// [`continue_lists_at`]; a second blank line ends all lists. A line of spaces
/// or tabs is blank too. Returns the section of the continued item.
pub fn check_list_ended(
    builder: &mut AstBuilder,
    ctx: &mut ParseContext,
    lines: [&str; 2],
) -> Option<NodeId> {
    let [line, next_line] = lines;
    if continuation_indent(line).is_some() || ctx.list.next_indent_node.is_some() {
        return None;
    }
    let Some(indent) = continuation_indent(next_line) else {
        close_lists(builder, ctx);
        return None;
    };
    continue_lists_at(builder, ctx, indent)
}

/// A non-bullet line at column `indent` continues the deepest open item whose
/// bullet is less indented and closes the lists nested deeper; when no item
/// qualifies, all lists end. Returns the section of the continued item.
pub fn continue_lists_at(
    builder: &mut AstBuilder,
    ctx: &mut ParseContext,
    indent: usize,
) -> Option<NodeId> {
    let continued = ctx
        .list
        .nested_lists
        .iter()
        .rposition(|&list_id| indent > bullet_indent(builder, list_id));
    let Some(depth) = continued else {
        close_lists(builder, ctx);
        return None;
    };
    ctx.list.nested_lists.truncate(depth + 1);
    let item_id = builder
        .arena
        .get(ctx.list.nested_lists[depth])
        .children
        .last()
        .copied()?;
    Some(super::section::get_or_create(builder, ctx, item_id))
}

const TAB_WIDTH: usize = 8;

/// Column of the first character of a non-blank line.
pub fn continuation_indent(line: &str) -> Option<usize> {
    let line = line.trim_end_matches('\r');
    let content = line.trim_start_matches([' ', '\t']);
    (!content.is_empty()).then(|| indent_columns(&line[..line.len() - content.len()]))
}

/// Columns taken by leading spaces and tabs, with Emacs tab stops.
fn indent_columns(indent: &str) -> usize {
    indent.chars().fold(0, |column, character| match character {
        '\t' => (column / TAB_WIDTH + 1) * TAB_WIDTH,
        _ => column + 1,
    })
}

/// Column of the bullet of the list's last item.
fn bullet_indent(builder: &AstBuilder, list_id: NodeId) -> usize {
    let arena = &builder.arena;
    arena
        .get(list_id)
        .children
        .last()
        .and_then(|&item_id| arena.get(item_id).title)
        .and_then(|title_id| arena.get(title_id).children.first().copied())
        .filter(|&id| arena.get(id).is(NodeType::Indent))
        .and_then(|id| arena.get(id).value.as_deref().map(indent_columns))
        .unwrap_or(0)
}

/// Leave all open lists; following content goes to the section around them.
pub fn close_lists(builder: &AstBuilder, ctx: &mut ParseContext) {
    ctx.exit_list();
    ctx.last_section = section_outside_lists(builder, ctx.last_section);
}

/// The section that contains the outermost list around `section_id`, so
/// content after a closed list no longer lands in its last item.
fn section_outside_lists(builder: &AstBuilder, section_id: Option<NodeId>) -> Option<NodeId> {
    let section = builder.arena.get(section_id?);
    let owner = builder.arena.get(section.parent?);
    if !owner.is(NodeType::ListItem) {
        return section_id;
    }
    let list = builder.arena.get(owner.parent?);
    let container_id = list.parent?;
    let container = builder.arena.get(container_id);
    let next = container.is(NodeType::Section).then_some(container_id);
    section_outside_lists(builder, next)
}

pub fn exit_if_not_list(builder: &mut AstBuilder, ctx: &mut ParseContext) {
    if ctx.list.next_indent_node.is_none()
        && ctx.last_value_was_newline
        && !ctx.list.nested_lists.is_empty()
    {
        close_lists(builder, ctx);
    }
}

const TAG_SEPARATOR: &str = "::";

/// Org Syntax: a tag ends at `::` with whitespace before it and whitespace or
/// the end of the line after it. `rest` starts at the candidate `::`.
pub fn is_tag_separator(before: Option<char>, rest: &str) -> bool {
    let Some(after) = rest.strip_prefix(TAG_SEPARATOR) else {
        return false;
    };
    before.is_some_and(is_blank)
        && after
            .chars()
            .next()
            .is_none_or(|next| is_blank(next) || matches!(next, '\n' | '\r'))
}

/// The tag is greedy, as in Emacs: only the last separator on the line counts.
pub fn has_later_tag_separator(rest: &str) -> bool {
    let line = rest.split('\n').next().unwrap_or_default();
    line.char_indices()
        .skip(1)
        .any(|(index, _)| is_tag_separator(line[..index].chars().next_back(), &line[index..]))
}

/// Org decides per item: only a title whose own bullet is unordered has a tag,
/// whatever the first bullet of the list.
pub fn is_unordered_item_title(arena: &Arena, title_id: NodeId) -> bool {
    let is_item_title = arena
        .get(title_id)
        .parent
        .is_some_and(|item_id| arena.get(item_id).title == Some(title_id));
    let bullet = arena
        .get(title_id)
        .children
        .iter()
        .find(|&&id| arena.get(id).is(NodeType::Operator))
        .copied()
        .and_then(|id| arena.get(id).value.as_deref());
    is_item_title && bullet.is_some_and(|bullet| !is_ordered(bullet))
}

/// The text before the separator becomes the `listTag`, as in TS; the
/// separator is an operator.
pub fn handle_list_tag(builder: &mut AstBuilder, tag_id: NodeId, start: usize) -> NodeId {
    builder.arena.get_mut(tag_id).node_type = NodeType::ListTag;
    builder.create_operator_node(TAG_SEPARATOR, start)
}

fn is_blank(c: char) -> bool {
    matches!(c, ' ' | '\t')
}

fn indent_level(ctx: &ParseContext, builder: &AstBuilder) -> usize {
    ctx.list
        .next_indent_node
        .and_then(|id| {
            builder
                .arena
                .get(id)
                .value
                .as_deref()
                .map(|value| value.len() / 2)
        })
        .unwrap_or(0)
}

fn get_or_create_list(
    builder: &mut AstBuilder,
    ctx: &mut ParseContext,
    level: usize,
    ordered: bool,
    start: usize,
) -> NodeId {
    prune_deeper_lists(builder, ctx, level);

    if let Some(existing_id) = same_level_list(builder, ctx, level) {
        return existing_id;
    }

    let parent_level = ctx
        .list
        .nested_lists
        .last()
        .map(|id| builder.arena.get(*id).level.unwrap_or(0))
        .unwrap_or(usize::MAX);
    if level > parent_level
        && let Some(parent_list_id) = ctx.list.nested_lists.last().copied()
    {
        if !can_nest_list_inside(&builder.arena, parent_list_id) {
            return parent_list_id;
        }
        create_parent_item_section(builder, ctx, parent_list_id);
    }

    create_new_list(builder, ctx, level, ordered, start)
}

fn create_new_list(
    builder: &mut AstBuilder,
    ctx: &mut ParseContext,
    level: usize,
    ordered: bool,
    start: usize,
) -> NodeId {
    let mut list = OrgNode::new(NodeType::List, start, start);
    list.level = Some(level);
    list.ordered = Some(ordered);
    let list_id = builder.arena.alloc(list);
    let parent_id = builder.find_parent_for_list(ctx, list_id);
    builder.arena.append_child(parent_id, list_id);
    ctx.add_nested_list(list_id);
    list_id
}

fn create_list_item(
    builder: &mut AstBuilder,
    list_id: NodeId,
    start: usize,
    end: usize,
    level: usize,
) -> NodeId {
    let mut item = OrgNode::new(NodeType::ListItem, start, end);
    item.level = Some(level);
    let item_id = builder.arena.alloc(item);
    builder.arena.append_child(list_id, item_id);

    let title_id = builder
        .arena
        .alloc(OrgNode::new(NodeType::Title, start, end));
    builder.arena.append_child(item_id, title_id);
    builder.arena.get_mut(item_id).title = Some(title_id);
    title_id
}

fn prune_deeper_lists(builder: &AstBuilder, ctx: &mut ParseContext, level: usize) {
    ctx.list
        .nested_lists
        .retain(|id| builder.arena.get(*id).level.unwrap_or(0) <= level);
}

/// Items at one indentation form one list whatever their bullets (Org lists
/// are structured by indentation; TS agrees).
fn same_level_list(builder: &AstBuilder, ctx: &ParseContext, level: usize) -> Option<NodeId> {
    ctx.list
        .nested_lists
        .last()
        .copied()
        .filter(|id| builder.arena.get(*id).level == Some(level))
}

fn create_parent_item_section(builder: &mut AstBuilder, ctx: &mut ParseContext, list_id: NodeId) {
    let Some(item_id) = builder.arena.get(list_id).children.last().copied() else {
        return;
    };

    if builder.arena.get(item_id).section.is_some() {
        return;
    }

    let section = OrgNode::new(NodeType::Section, builder.last_pos, builder.last_pos);
    let section_id = builder.arena.alloc(section);
    builder.arena.get_mut(item_id).section = Some(section_id);
    builder.arena.get_mut(section_id).parent = Some(item_id);
    ctx.last_section = Some(section_id);
}
