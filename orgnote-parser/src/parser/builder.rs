use std::cell::Cell;
use std::ops::Deref;
use std::sync::Arc;

use crate::parser::{context::ParseContext, handlers::section, paragraph::is_paragraph_able};
use crate::types::{arena::Arena, node::NodeId, node::OrgNode, node_type::NodeType};

type ParentMatcher = fn(&AstBuilder, &ParseContext, NodeId, NodeId) -> Option<NodeId>;

pub struct AstBuilder {
    pub arena: Arena,
    pub last_node: NodeId,
    pub last_pos: usize,
    input: Arc<str>,
    scan_limit: usize,
    known_line: Cell<Option<KnownLine>>,
}

#[derive(Clone, Copy)]
struct KnownLine {
    from: usize,
    newline: usize,
}

pub struct SourceLine {
    input: Arc<str>,
    start: usize,
    end: usize,
}

impl Deref for SourceLine {
    type Target = str;

    fn deref(&self) -> &str {
        &self.input[self.start..self.end]
    }
}

impl AstBuilder {
    pub fn new() -> Self {
        let arena = Arena::new();
        let root_id = arena.root_id();
        Self {
            arena,
            last_node: root_id,
            last_pos: 0,
            input: Arc::from(""),
            scan_limit: 0,
            known_line: Cell::default(),
        }
    }

    pub fn with_input(input: &str) -> Self {
        Self::with_shared_input(Arc::from(input))
    }

    pub fn with_shared_input(input: Arc<str>) -> Self {
        let scan_limit = input.len();
        Self {
            input,
            scan_limit,
            ..Self::new()
        }
    }

    pub fn input_slice(&self, start: usize, end: usize) -> &str {
        self.input.get(start..end).unwrap_or("")
    }

    pub fn input_len(&self) -> usize {
        self.scan_limit
    }

    pub fn input(&self) -> &str {
        &self.input
    }

    pub fn set_scan_limit(&mut self, limit: Option<usize>) {
        self.scan_limit = limit.unwrap_or(self.input.len()).min(self.input.len());
    }

    /// Scans forward from `start` to find first occurrence of `close`.
    /// NOTE: org-syntax prohibits `]]` inside link URLs and `>` inside
    /// timestamps, so this greedy scan is correct in practice.
    /// A `stop_at` boundary in the middle of a multi-char construct
    /// may produce a partial node — acceptable for the streaming use case.
    pub fn line_from(&self, start: usize) -> SourceLine {
        let start = start.min(self.input_len());
        SourceLine {
            input: Arc::clone(&self.input),
            start,
            end: self.newline_at_or_after(start).min(self.input_len()),
        }
    }

    fn newline_at_or_after(&self, start: usize) -> usize {
        if let Some(known) = self.known_line.get()
            && (known.from..=known.newline).contains(&start)
        {
            return known.newline;
        }
        let newline = self.input[start..]
            .find('\n')
            .map_or(self.input.len(), |offset| start + offset);
        self.known_line.set(Some(KnownLine {
            from: start,
            newline,
        }));
        newline
    }

    pub fn find_closing(&self, start: usize, close: char) -> Option<usize> {
        self.input_slice(start, self.input_len())
            .find(close)
            .map(|index| start + index + close.len_utf8())
    }

    pub fn attach_to_tree(&mut self, ctx: &ParseContext, node_id: NodeId) {
        let parent_id = self.find_parent_for_node(ctx, node_id, self.last_node);
        self.arena.append_child(parent_id, node_id);
    }

    pub fn save_last_node(&mut self, node_id: NodeId) {
        self.last_node = node_id;
        self.last_pos = self.arena.get(node_id).end;
    }

    pub fn create_unresolved(&mut self, value: &str, start: usize) -> NodeId {
        let end = start + value.len();
        let node = OrgNode::new_with_value(NodeType::Unresolved, start, end, value.to_string());
        self.arena.alloc(node)
    }

    pub fn create_text(&mut self, value: &str, start: usize) -> NodeId {
        let end = start + value.len();
        let node = OrgNode::new_with_value(NodeType::Text, start, end, value.to_string());
        self.arena.alloc(node)
    }

    pub fn create_newline(&mut self, start: usize) -> NodeId {
        let node = OrgNode::new_with_value(NodeType::NewLine, start, start + 1, "\n".to_string());
        self.arena.alloc(node)
    }

    pub fn create_operator_node(&mut self, value: &str, start: usize) -> NodeId {
        let end = start + value.len();
        let node = OrgNode::new_with_value(NodeType::Operator, start, end, value.to_string());
        self.arena.alloc(node)
    }

    pub fn create_indent_node(&mut self, value: &str, start: usize) -> NodeId {
        let end = start + value.len();
        let node = OrgNode::new_with_value(NodeType::Indent, start, end, value.to_string());
        self.arena.alloc(node)
    }

    /// Remove the last `n` bytes from the last text node's value and shrink its end.
    /// Used when we discover that a text node's tail belongs to an inline object
    /// (e.g. `src` before `_python{...}`).
    /// True when the last node is plain text that ends at `end` with `suffix`
    /// (not the body of a sub/superscript), so the suffix can be cut off.
    pub fn last_text_ends_with(&self, suffix: &str, end: usize) -> bool {
        let last = self.arena.get(self.last_node);
        let in_script = last.parent.is_some_and(|parent| {
            node_is_any(
                self.arena.get(parent),
                &[NodeType::Subscript, NodeType::Superscript],
            )
        });
        last.is(NodeType::Text)
            && !in_script
            && last.end == end
            && last
                .value
                .as_deref()
                .is_some_and(|value| value.ends_with(suffix))
    }

    /// Detach the indent right before `node_id` in `parent_id`, if any, so a
    /// line element (block, planning) can own its indentation.
    pub fn take_preceding_indent(&mut self, parent_id: NodeId, node_id: NodeId) -> Option<NodeId> {
        let children = &self.arena.get(parent_id).children;
        let index = children
            .iter()
            .position(|&id| id == node_id)?
            .checked_sub(1)?;
        let indent_id = children[index];
        let indent = self.arena.get(indent_id);
        if !indent.is(NodeType::Indent) || indent.end != self.arena.get(node_id).start {
            return None;
        }
        self.arena.get_mut(parent_id).children.remove(index);
        self.arena.get_mut(indent_id).parent = None;
        Some(indent_id)
    }

    pub fn truncate_last_text_by(&mut self, n: usize) {
        use crate::types::node_type::NodeType;
        let last = self.arena.get_mut(self.last_node);
        if !last.is(NodeType::Text) || n == 0 {
            return;
        }
        if let Some(ref mut v) = last.value {
            let new_len = v.len().saturating_sub(n);
            v.truncate(new_len);
        }
        last.end = last.end.saturating_sub(n);
        // If the text node is now empty, remove it from its parent's children list.
        let new_end = self.arena.get(self.last_node).end;
        let new_start = self.arena.get(self.last_node).start;
        if new_end <= new_start {
            let empty_id = self.last_node;
            if let Some(parent_id) = self.arena.get(empty_id).parent {
                self.arena
                    .get_mut(parent_id)
                    .children
                    .retain(|&c| c != empty_id);
            }
        }
    }

    pub fn upsert_text(&mut self, value: &str, start: usize) -> Option<NodeId> {
        if self.arena.get(self.last_node).is(NodeType::Text) {
            self.append_to_last_text(value);
            return None;
        }

        Some(self.create_text(value, start))
    }

    pub fn upsert_text_or_create(&mut self, value: &str, start: usize) -> NodeId {
        self.upsert_text(value, start).unwrap_or(self.last_node)
    }

    pub fn create_headline(&mut self, stars: &str, start: usize) -> NodeId {
        let level = stars.trim().len();
        let end = start + stars.len();
        let mut headline = OrgNode::new(NodeType::Headline, start, end);
        headline.level = Some(level);
        let headline_id = self.arena.alloc(headline);

        let title_id = self.arena.alloc(OrgNode::new(NodeType::Title, start, end));
        self.arena.append_child(headline_id, title_id);
        self.arena.get_mut(headline_id).title = Some(title_id);

        let operator_id = self.create_operator_node(stars, start);
        self.arena.append_child(title_id, operator_id);

        headline_id
    }

    pub fn get_or_create_section(&mut self, ctx: &mut ParseContext) -> Option<NodeId> {
        section::get_or_create_for_last_node(self, ctx);
        ctx.last_section
    }

    pub fn find_parent_for_list(&self, ctx: &ParseContext, _list_id: NodeId) -> NodeId {
        if let Some(section_id) = ctx.last_section {
            return section_id;
        }

        if let Some(parent_list_id) = ctx.list.nested_lists.last().copied()
            && let Some(last_item) = self.arena.get(parent_list_id).children.last().copied()
        {
            if let Some(section_id) = self.arena.get(last_item).section {
                return section_id;
            }
            return last_item;
        }

        self.arena.root_id()
    }

    pub fn find_parent_for_node(
        &self,
        ctx: &ParseContext,
        src_id: NodeId,
        dst_id: NodeId,
    ) -> NodeId {
        let mut current_dst = dst_id;
        loop {
            if let Some(parent) = self.find_matching_parent(ctx, src_id, current_dst) {
                return parent;
            }
            match self.arena.get(current_dst).parent {
                Some(parent_id) => current_dst = parent_id,
                None => return self.arena.root_id(),
            }
        }
    }

    fn find_matching_parent(
        &self,
        ctx: &ParseContext,
        src_id: NodeId,
        dst_id: NodeId,
    ) -> Option<NodeId> {
        parent_matchers()
            .iter()
            .find_map(|matcher| matcher(self, ctx, src_id, dst_id))
    }

    fn match_parent_already_exists(
        &self,
        _ctx: &ParseContext,
        src_id: NodeId,
        _dst_id: NodeId,
    ) -> Option<NodeId> {
        self.arena.get(src_id).parent
    }

    fn match_inside_open_markup(
        &self,
        ctx: &ParseContext,
        src_id: NodeId,
        _dst_id: NodeId,
    ) -> Option<NodeId> {
        ctx.markup
            .stack
            .iter()
            .rev()
            .map(|(id, _)| *id)
            .find(|id| *id != src_id)
    }

    fn match_cell_src(
        &self,
        _ctx: &ParseContext,
        src_id: NodeId,
        dst_id: NodeId,
    ) -> Option<NodeId> {
        let src = self.arena.get(src_id);
        let dst = self.arena.get(dst_id);
        (src.is(NodeType::TableCell) && dst.is(NodeType::TableRow)).then_some(dst_id)
    }

    fn match_part_of_section(
        &self,
        ctx: &ParseContext,
        _src_id: NodeId,
        dst_id: NodeId,
    ) -> Option<NodeId> {
        let dst = self.arena.get(dst_id);
        let parent = dst.parent.map(|id| self.arena.get(id));
        if ctx.inside_headline
            || !dst.is(NodeType::Title)
            || !is_node_type(parent, NodeType::Headline)
        {
            return None;
        }
        dst.parent
            .and_then(|parent_id| self.arena.get(parent_id).section)
    }

    fn match_part_of_table(
        &self,
        ctx: &ParseContext,
        src_id: NodeId,
        dst_id: NodeId,
    ) -> Option<NodeId> {
        use crate::tokenizer::token::TokenKind;

        let src = self.arena.get(src_id);
        let dst = self.arena.get(dst_id);
        if !dst.is(NodeType::Table) {
            return None;
        }

        let is_table_part = src.is(NodeType::TableRow) || src.is(NodeType::Indent);
        let is_newline_between_rows = src.is(NodeType::NewLine)
            && matches!(ctx.next_token_kind, Some(TokenKind::Pipe) | None);
        (is_table_part || is_newline_between_rows).then_some(dst_id)
    }

    fn match_cell_dst(
        &self,
        _ctx: &ParseContext,
        src_id: NodeId,
        dst_id: NodeId,
    ) -> Option<NodeId> {
        let src = self.arena.get(src_id);
        let dst = self.arena.get(dst_id);
        (dst.is(NodeType::TableCell) && is_table_cell_content(src)).then_some(dst_id)
    }

    fn match_inline_html(
        &self,
        _ctx: &ParseContext,
        src_id: NodeId,
        dst_id: NodeId,
    ) -> Option<NodeId> {
        let src = self.arena.get(src_id);
        let dst = self.arena.get(dst_id);
        let is_child = node_is_any(src, &[NodeType::Keyword, NodeType::NewLine]);
        (is_child && dst.is(NodeType::InlineHtml)).then_some(dst_id)
    }

    fn match_part_of_property_keyword(
        &self,
        _ctx: &ParseContext,
        _src_id: NodeId,
        dst_id: NodeId,
    ) -> Option<NodeId> {
        let dst = self.arena.get(dst_id);
        (dst.is(NodeType::Keyword) && self.first_child_value_is(dst, "#+property:"))
            .then_some(dst_id)
    }

    fn match_part_of_keyword(
        &self,
        _ctx: &ParseContext,
        src_id: NodeId,
        dst_id: NodeId,
    ) -> Option<NodeId> {
        let src = self.arena.get(src_id);
        let dst = self.arena.get(dst_id);
        if !dst.is(NodeType::Keyword) {
            return None;
        }
        (src.is(NodeType::TagList) || src.is(NodeType::Text) && dst.children.len() < 2)
            .then_some(dst_id)
    }

    fn match_part_of_block_property(
        &self,
        _ctx: &ParseContext,
        src_id: NodeId,
        dst_id: NodeId,
    ) -> Option<NodeId> {
        let src = self.arena.get(src_id);
        let dst = self.arena.get(dst_id);
        (src.is(NodeType::Text) && dst.is(NodeType::BlockProperty) && dst.children.len() < 2)
            .then_some(dst_id)
    }

    fn match_destination_root(
        &self,
        _ctx: &ParseContext,
        src_id: NodeId,
        dst_id: NodeId,
    ) -> Option<NodeId> {
        let dst = self.arena.get(dst_id);
        let src = self.arena.get(src_id);
        let allowed = !node_is_any(src, &[NodeType::TableCell, NodeType::TableRow]);
        (dst.is(NodeType::Root) && allowed).then_some(dst_id)
    }

    fn match_comment_parent(
        &self,
        _ctx: &ParseContext,
        src_id: NodeId,
        dst_id: NodeId,
    ) -> Option<NodeId> {
        let src = self.arena.get(src_id);
        let dst = self.arena.get(dst_id);
        (src.is(NodeType::Text) && dst.is(NodeType::Comment)).then_some(dst_id)
    }

    fn match_not_list_indent_in_section(
        &self,
        ctx: &ParseContext,
        src_id: NodeId,
        _dst_id: NodeId,
    ) -> Option<NodeId> {
        let src = self.arena.get(src_id);
        let current_text = ctx.current_token_text.as_deref().unwrap_or("");
        if src.is(NodeType::Indent)
            && !ParseContext::is_list_operator(current_text)
            && ctx.last_section.is_some()
        {
            return ctx.last_section;
        }

        None
    }

    fn match_keyword(&self, _ctx: &ParseContext, src_id: NodeId, dst_id: NodeId) -> Option<NodeId> {
        let src = self.arena.get(src_id);
        let dst = self.arena.get(dst_id);
        let dst_allowed = node_is_any(
            dst,
            &[
                NodeType::SrcBlock,
                NodeType::BlockFooter,
                NodeType::BlockHeader,
                NodeType::BlockBody,
            ],
        );
        (src.is(NodeType::Keyword) && dst_allowed).then_some(dst_id)
    }

    fn match_node_after_list_same_level(
        &self,
        ctx: &ParseContext,
        _src_id: NodeId,
        _dst_id: NodeId,
    ) -> Option<NodeId> {
        let top_level_list = ctx.top_level_list()?;
        let no_next_indent = ctx.list.next_indent_node.is_none();
        let prev_was_newline = ctx.last_value_was_newline;
        let current_text = ctx.current_token_text.as_deref().unwrap_or("");
        if no_next_indent && prev_was_newline && !ParseContext::is_list_operator(current_text) {
            return self.arena.get(top_level_list).parent;
        }

        None
    }

    fn match_inside_list(
        &self,
        ctx: &ParseContext,
        src_id: NodeId,
        dst_id: NodeId,
    ) -> Option<NodeId> {
        let src = self.arena.get(src_id);
        let section_id = ctx.last_section?;
        let section = self.arena.get(section_id);
        let parent_matched = parent_is_any(
            self,
            dst_id,
            &[NodeType::List, NodeType::ListItem, NodeType::Root],
        );
        if self.can_attach_inside_list(ctx, src, section_id, section, parent_matched) {
            return Some(section_id);
        }
        None
    }

    fn match_nested_headline(
        &self,
        _ctx: &ParseContext,
        src_id: NodeId,
        dst_id: NodeId,
    ) -> Option<NodeId> {
        let src = self.arena.get(src_id);
        let dst = self.arena.get(dst_id);
        if !src.is(NodeType::Headline) || !dst.is(NodeType::Headline) {
            return None;
        }
        let can_nest = crate::parser::nesting::can_nest_headline_inside(&self.arena, dst_id);
        (is_deeper_headline(src, dst) && can_nest).then_some(dst.section?)
    }

    fn match_inside_headline_title(
        &self,
        ctx: &ParseContext,
        src_id: NodeId,
        dst_id: NodeId,
    ) -> Option<NodeId> {
        let src = self.arena.get(src_id);
        if !ctx.inside_headline
            || node_is_any(
                src,
                &[NodeType::Headline, NodeType::Section, NodeType::Title],
            )
        {
            return None;
        }

        find_parent_with_type(self, dst_id, NodeType::Headline)
            .and_then(|headline_id| self.arena.get(headline_id).title)
    }

    fn match_inside_list_item_title(
        &self,
        _ctx: &ParseContext,
        src_id: NodeId,
        dst_id: NodeId,
    ) -> Option<NodeId> {
        let src = self.arena.get(src_id);
        let dst = self.arena.get(dst_id);
        let is_list_item_title =
            dst.is(NodeType::Title) && parent_is(self, dst_id, NodeType::ListItem);
        let title_open = !last_child_is(self, dst, NodeType::NewLine);
        let src_allowed = !node_is_any(
            src,
            &[NodeType::Headline, NodeType::Section, NodeType::Title],
        );
        (is_list_item_title && src_allowed && title_open).then_some(dst_id)
    }

    fn match_common_destination(
        &self,
        _ctx: &ParseContext,
        src_id: NodeId,
        dst_id: NodeId,
    ) -> Option<NodeId> {
        let src = self.arena.get(src_id);
        let dst = self.arena.get(dst_id);
        if node_is_any(
            src,
            &[NodeType::Headline, NodeType::TableRow, NodeType::TableCell],
        ) {
            return None;
        }
        self.is_common_parent(dst_id, dst).then_some(dst_id)
    }

    fn can_attach_inside_list(
        &self,
        ctx: &ParseContext,
        src: &OrgNode,
        section_id: NodeId,
        section: &OrgNode,
        parent_matched: bool,
    ) -> bool {
        parent_matched
            && !ctx.inside_headline
            && !src.is(NodeType::ListItem)
            && !ctx.list.inside_list_item
            && (!parent_is(self, section_id, NodeType::ListItem)
                || self.is_nested_list_section(src, section))
    }

    fn is_nested_list_section(&self, src: &OrgNode, section: &OrgNode) -> bool {
        let Some(parent_id) = section.parent else {
            return false;
        };
        let Some(grandparent_id) = self.arena.get(parent_id).parent else {
            return false;
        };
        let grandparent = self.arena.get(grandparent_id);
        grandparent.is(NodeType::List) && src.level > grandparent.level
    }

    fn is_common_parent(&self, dst_id: NodeId, dst: &OrgNode) -> bool {
        node_is_any(dst, &[NodeType::Root, NodeType::Headline])
            || parent_is(self, dst_id, NodeType::Headline) && dst.is(NodeType::Section)
            || parent_is(self, dst_id, NodeType::ListItem)
                && dst.is(NodeType::Section)
                && !self.arena.get(self.last_node).is(NodeType::NewLine)
    }

    fn first_child_value_is(&self, node: &OrgNode, value: &str) -> bool {
        node.children
            .first()
            .and_then(|child_id| self.arena.get(*child_id).value.as_deref())
            == Some(value)
    }

    fn append_to_last_text(&mut self, value: &str) {
        let node = self.arena.get_mut(self.last_node);
        node.value.get_or_insert_default().push_str(value);
        node.end += value.len();
    }
}

impl Default for AstBuilder {
    fn default() -> Self {
        Self::new()
    }
}

fn parent_matchers() -> &'static [ParentMatcher] {
    &[
        AstBuilder::match_parent_already_exists,
        AstBuilder::match_inside_open_markup,
        AstBuilder::match_cell_src,
        AstBuilder::match_part_of_section,
        AstBuilder::match_part_of_table,
        AstBuilder::match_cell_dst,
        AstBuilder::match_inline_html,
        AstBuilder::match_part_of_property_keyword,
        AstBuilder::match_part_of_keyword,
        AstBuilder::match_part_of_block_property,
        AstBuilder::match_destination_root,
        AstBuilder::match_comment_parent,
        AstBuilder::match_not_list_indent_in_section,
        AstBuilder::match_keyword,
        AstBuilder::match_node_after_list_same_level,
        AstBuilder::match_inside_list,
        AstBuilder::match_nested_headline,
        AstBuilder::match_inside_headline_title,
        AstBuilder::match_inside_list_item_title,
        AstBuilder::match_common_destination,
    ]
}

fn is_node_type(node: Option<&OrgNode>, node_type: NodeType) -> bool {
    node.is_some_and(|node| node.is(node_type))
}

fn node_is_any(node: &OrgNode, node_types: &[NodeType]) -> bool {
    node_types.iter().any(|node_type| node.is(*node_type))
}

fn parent_is(builder: &AstBuilder, node_id: NodeId, node_type: NodeType) -> bool {
    builder
        .arena
        .get(node_id)
        .parent
        .is_some_and(|parent_id| builder.arena.get(parent_id).is(node_type))
}

fn find_parent_with_type(
    builder: &AstBuilder,
    node_id: NodeId,
    node_type: NodeType,
) -> Option<NodeId> {
    let mut current = Some(node_id);
    while let Some(current_id) = current {
        let node = builder.arena.get(current_id);
        if node.is(node_type) {
            return Some(current_id);
        }
        current = node.parent;
    }
    None
}

fn parent_is_any(builder: &AstBuilder, node_id: NodeId, node_types: &[NodeType]) -> bool {
    builder
        .arena
        .get(node_id)
        .parent
        .is_some_and(|parent_id| node_is_any(builder.arena.get(parent_id), node_types))
}

fn last_child_is(builder: &AstBuilder, node: &OrgNode, node_type: NodeType) -> bool {
    node.children
        .last()
        .is_some_and(|child_id| builder.arena.get(*child_id).is(node_type))
}

fn is_deeper_headline(src: &OrgNode, dst: &OrgNode) -> bool {
    src.level
        .zip(dst.level)
        .is_some_and(|(src_level, dst_level)| src_level > dst_level)
}

/// Any inline object can live in a cell (one source of truth with
/// paragraphs); rows end at newlines.
fn is_table_cell_content(node: &OrgNode) -> bool {
    (is_paragraph_able(node.node_type) && !node.is(NodeType::NewLine))
        || node_is_any(node, &[NodeType::TodoKeyword, NodeType::Operator])
}
