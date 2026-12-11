use std::sync::Arc;

use crate::parser::block_content;
use crate::parser::builder::AstBuilder;
use crate::parser::context::ParseContext;
use crate::parser::handlers::inline_objects;
use crate::parser::handlers::{
    block, bracket, clock, comment, date, drawer, entity, fixed_width, footnote, headline,
    horizontal_rule, keyword, latex_env, link, list, markup, planning, property, section, table,
};
use crate::tokenizer::token::{Token, TokenKind};
use crate::tokenizer::tokenizer::Tokenizer;
use crate::tools::position::PositionMap;
use crate::types::node_type::NodeType;
use crate::types::{arena::Arena, config::ParserConfig, node::NodeId};

pub struct Parser {
    pub builder: AstBuilder,
    pub ctx: ParseContext,
    tokens: Vec<Token>,
    cursor: usize,
    input: Arc<str>,
    tokenized_until: usize,
    parsed_byte_pos: usize,
    positions: PositionMap,
    complete: bool,
    /// Built on the first `#+begin_`: where blocks can close.
    block_index: Option<crate::parser::block_index::BlockIndex>,
    /// Set by a block rewind while a token is handled: the token's line state
    /// must not overwrite the restored state.
    rewound: bool,
    config: ParserConfig,
    next_pass: usize,
    pass_started: bool,
    next_link_scan: usize,
    body_job: Option<block_content::BodyJob>,
}

type FinalizationPass = fn(&mut Parser) -> bool;

const LINK_NODES_PER_STEP: usize = 16_384;

const FINALIZATION_PASSES: [FinalizationPass; 7] = [
    Parser::annotate_link_types_step,
    |parser| {
        crate::parser::property_keyword::collect_property_keywords(&mut parser.builder.arena);
        true
    },
    |parser| {
        finalize_positions(&mut parser.builder.arena);
        true
    },
    |parser| {
        crate::parser::inline_html::wrap_inline_html(&mut parser.builder.arena);
        true
    },
    |parser| {
        finalize_positions(&mut parser.builder.arena);
        true
    },
    |parser| {
        crate::parser::paragraph::wrap_paragraphs(&mut parser.builder.arena);
        true
    },
    |parser| {
        finalize_positions(&mut parser.builder.arena);
        true
    },
];

impl Parser {
    pub fn new(input: &str) -> Self {
        Self::with_config(input, ParserConfig::default())
    }

    pub fn with_config(input: &str, config: ParserConfig) -> Self {
        let input: Arc<str> = Arc::from(input);
        Self {
            builder: AstBuilder::with_shared_input(Arc::clone(&input)),
            ctx: ParseContext::new(),
            tokens: Vec::new(),
            cursor: 0,
            input,
            tokenized_until: 0,
            parsed_byte_pos: 0,
            positions: PositionMap::new(),
            complete: false,
            block_index: None,
            rewound: false,
            config,
            next_pass: 0,
            pass_started: false,
            next_link_scan: 0,
            body_job: None,
        }
    }

    /// A parser for the body of a block with Org content, `nesting_base`
    /// levels deep in the enclosing document.
    pub(crate) fn nested(input: &str, config: ParserConfig, nesting_base: usize) -> Self {
        let mut parser = Self::with_config(input, config);
        parser.builder.arena.nesting_base = nesting_base;
        parser
    }

    pub fn advance(&mut self, max_tokens: usize) -> bool {
        if !self.run_body_job(max_tokens) {
            return false;
        }
        if self.complete {
            return true;
        }

        for _ in 0..max_tokens {
            if self.reached_stop_position() {
                return true;
            }

            self.buffer_current_line();
            let Some(token) = self.next_token() else {
                // A last `#+end_` line without a newline still closes its block.
                self.flush_keyword_if_pending();
                if self.body_job.is_some() {
                    return false;
                }
                if self.rewind_unclosed_block(self.input.len()) {
                    // Not inside a token: nothing to protect from finish_token.
                    self.rewound = false;
                    continue;
                }
                self.handle_end_of_file();
                self.parsed_byte_pos = self.input.len();
                self.complete = true;
                return self.body_job.is_none();
            };
            if token.kind == TokenKind::NewLine {
                self.buffer_current_line();
            }

            let completed_line = token.kind == TokenKind::NewLine;
            let token_end = token.end;
            self.handle_token(token);
            // After a rewind the buffer is empty and the position was reset.
            if !self.tokens.is_empty() {
                self.parsed_byte_pos = self
                    .tokens
                    .get(self.cursor.saturating_sub(1))
                    .map_or(token_end, |consumed| consumed.end);
            }
            if completed_line {
                self.discard_consumed_tokens();
            }
            if self.body_job.is_some() {
                return false;
            }
        }
        false
    }

    fn run_body_job(&mut self, budget: usize) -> bool {
        let Some(job) = self.body_job.as_mut() else {
            return true;
        };
        if !job.step(&mut self.builder.arena, budget) {
            return false;
        }
        self.body_job = None;
        true
    }

    fn discard_consumed_tokens(&mut self) {
        self.tokens.drain(..self.cursor);
        self.cursor = 0;
    }

    fn buffer_current_line(&mut self) {
        if self.cursor >= self.tokens.len() {
            self.buffer_next_line();
        }
    }

    fn buffer_next_line(&mut self) {
        let scan_limit = self.builder.input_len();
        if self.tokenized_until >= scan_limit {
            return;
        }

        let start = self.tokenized_until;
        let remaining = &self.input[start..scan_limit];
        let line_length = remaining
            .find('\n')
            .map_or(remaining.len(), |newline| newline + 1);
        let end = start + line_length;
        let line = &self.input[start..end];
        self.positions.extend(line, start);
        let line_tokens = Tokenizer::new(line, 0).map(|mut token| {
            token.start += start;
            token.end += start;
            token
        });

        self.tokens.extend(line_tokens);
        self.tokenized_until = end;
    }

    fn buffer_through(&mut self, end: usize) {
        while self.tokenized_until < end {
            let previous = self.tokenized_until;
            self.buffer_next_line();
            if self.tokenized_until == previous {
                return;
            }
        }
    }

    fn reached_stop_position(&self) -> bool {
        self.ctx
            .stop_at
            .is_some_and(|stop| self.current_utf16_pos() >= stop)
    }

    fn next_token(&mut self) -> Option<Token> {
        let token = self.tokens.get(self.cursor).cloned()?;
        self.cursor += 1;
        Some(token)
    }

    fn peek_kind(&self) -> Option<TokenKind> {
        self.tokens.get(self.cursor).map(|token| token.kind)
    }

    fn peek_text(&self) -> Option<&str> {
        self.tokens
            .get(self.cursor)
            .map(|token| token.text.as_str())
    }

    fn peek_token_at(&self, offset: usize) -> Option<&Token> {
        self.tokens.get(self.cursor + offset)
    }

    fn handle_token(&mut self, token: Token) {
        self.ctx.current_token_text = Some(token.text.clone());
        self.ctx.next_token_kind = self.peek_kind();

        if self.handle_pending_headline(&token) {
            return;
        }

        let node_id = self.create_node_for_token(&token);
        if node_id.is_none() && self.ctx.pending_stars.is_some() {
            self.ctx.current_token_text = None;
            return;
        }

        self.attach_created_node(node_id);
        // Reset list-item context AFTER attaching the node so attach_to_tree
        // can still route newlines into listItem.title while inside_list_item=true.
        if token.kind == TokenKind::NewLine {
            self.ctx.list.inside_list_item = false;
        }
        if std::mem::take(&mut self.rewound) {
            return;
        }
        self.finish_token(token.kind, &token.text);
    }

    fn handle_pending_headline(&mut self, token: &Token) -> bool {
        if self.ctx.pending_stars.is_none() {
            return false;
        }

        if token.kind == TokenKind::Star {
            headline::continue_pending(&mut self.builder, &mut self.ctx, token);
            self.ctx.current_token_text = None;
            return true;
        }

        // Org Syntax: headline stars are followed by a space (not a tab or `\r`).
        if token.kind == TokenKind::Whitespace && token.text.starts_with(' ') {
            headline::continue_pending(&mut self.builder, &mut self.ctx, token);
            // The marker takes one space; the rest starts the title, as in TS.
            self.consume_tokens_until(token, token.start + 1);
            self.finish_token(token.kind, &token.text);
            return true;
        }

        self.resolve_pending_stars_before(token);
        false
    }

    fn resolve_pending_stars_before(&mut self, token: &Token) {
        let Some((start, count)) = self.ctx.pending_stars else {
            return;
        };
        // The stars occupy the line start: `*1. x` is not a list item.
        self.ctx.at_line_start = false;

        if count == 1 && self.try_open_pending_star_markup(start, token).is_some() {
            self.ctx.pending_stars = None;
            return;
        }

        headline::flush_pending_stars(&mut self.builder, &mut self.ctx);
    }

    fn try_open_pending_star_markup(&mut self, start: usize, next_token: &Token) -> Option<NodeId> {
        let prev_text = self.source_char_before(start);
        let star_token = Token {
            kind: TokenKind::Star,
            start,
            end: start + 1,
            text: "*".to_string(),
        };
        let node_id = markup::handle(
            &mut self.builder,
            &mut self.ctx,
            &star_token,
            prev_text.as_deref(),
            Some(next_token.text.as_str()),
        )?;
        self.attach_created_node(Some(node_id));
        Some(node_id)
    }

    /// Route tokens that belong to planning or clock lines.
    #[inline]
    fn route_planning_clock_token(&mut self, token: &Token) -> Option<Option<NodeId>> {
        let is_date_start = matches!(token.kind, TokenKind::AngleOpen | TokenKind::OpenBracket);
        // A bracket that does not open a timestamp ends the planning/clock line
        // content, so what follows keeps its document order in the section.
        if is_date_start && !date::starts_date(&self.builder, token) {
            planning::close(&mut self.builder, &mut self.ctx);
            clock::close(&mut self.builder, &mut self.ctx);
        }
        if self.ctx.current_planning.is_some() && token.kind != TokenKind::NewLine && !is_date_start
        {
            return Some(planning::route_to_planning(
                &mut self.builder,
                &self.ctx,
                token,
            ));
        }
        if self.ctx.current_clock.is_some() && token.kind != TokenKind::NewLine && !is_date_start {
            return Some(clock::route_token(&mut self.builder, &self.ctx, token));
        }
        None
    }

    /// Route a token into the open block body.
    /// Returns `Some(result)` if the token was consumed (caller should return),
    /// or `None` if normal dispatch should continue.
    #[inline]
    fn route_block_body_token(&mut self, token: &Token) -> Option<Option<NodeId>> {
        if self.ctx.block.current_body.is_none() || self.ctx.inside_keyword {
            return None;
        }
        match token.kind {
            TokenKind::NewLine => {
                self.ctx.block.line_only_whitespace = true;
                Some(block::route_to_body(&mut self.builder, &self.ctx, token))
            }
            TokenKind::Whitespace if self.ctx.block.line_only_whitespace => {
                Some(block::route_to_body(&mut self.builder, &self.ctx, token))
            }
            TokenKind::Hash
                if (self.ctx.at_line_start || self.ctx.block.line_only_whitespace)
                    && self.peek_kind() == Some(TokenKind::Plus) =>
            {
                // Potential #+end_ — fall through to outer dispatch
                None
            }
            TokenKind::Star
                if self.ctx.at_line_start
                    && crate::parser::block_index::is_headline(&self.input[token.start..]) =>
            {
                // A headline ends an unclosed block: reparse its body, then
                // read this headline again.
                self.ctx.block.line_only_whitespace = false;
                self.rewind_unclosed_block(token.start);
                Some(None)
            }
            _ => {
                self.ctx.block.line_only_whitespace = false;
                Some(block::route_to_body(&mut self.builder, &self.ctx, token))
            }
        }
    }

    /// Table exit guards: exits table on non-pipe at line-start, discards
    /// trailing whitespace outside cells. Returns None to signal early exit.
    #[inline]
    fn handle_table_exit_guards(&mut self, token: &Token) -> Option<()> {
        let indents_next_row =
            token.kind == TokenKind::Whitespace && self.peek_kind() == Some(TokenKind::Pipe);
        if self.ctx.table.inside
            && self.ctx.at_line_start
            && !matches!(token.kind, TokenKind::Pipe | TokenKind::NewLine)
            && !indents_next_row
        {
            table::exit(&mut self.ctx);
        }
        if self.ctx.table.inside
            && !self.ctx.table.inside_cell
            && !self.ctx.at_line_start
            && token.kind == TokenKind::Whitespace
        {
            return None;
        }
        Some(())
    }

    fn create_node_for_token(&mut self, token: &Token) -> Option<NodeId> {
        self.release_unused_list_indent(token);
        if self.should_exit_list_now(token) {
            list::close_lists(&self.builder, &mut self.ctx);
        }
        self.handle_table_exit_guards(token)?;

        if let Some(r) = self.route_block_body_token(token) {
            return r;
        }

        if let Some(r) = self.route_planning_clock_token(token) {
            return r;
        }

        // Raw markup routing: inside ~ or = ALL tokens become raw text,
        // EXCEPT the closing marker token (handled by markup dispatch).
        if self.ctx.markup.inside_raw && token.kind != TokenKind::NewLine {
            let is_close_marker = {
                let raw_id = self.ctx.markup.raw_node;
                let marker = raw_id
                    .map(|id| {
                        let nt = self.builder.arena.get(id).node_type;
                        match nt {
                            crate::types::node_type::NodeType::InlineCode => "~",
                            crate::types::node_type::NodeType::Verbatim => "=",
                            _ => "",
                        }
                    })
                    .unwrap_or("");
                token.text.as_str() == marker && !marker.is_empty()
            };
            if !is_close_marker {
                // Merge into last text child of the raw markup node, or create new
                if let Some(raw_id) = self.ctx.markup.raw_node {
                    let last_text = self
                        .builder
                        .arena
                        .get(raw_id)
                        .children
                        .iter()
                        .rev()
                        .copied()
                        .find(|&id| {
                            self.builder.arena.get(id).node_type
                                == crate::types::node_type::NodeType::Text
                        });
                    if let Some(text_id) = last_text {
                        let added = token.text.len();
                        let n = self.builder.arena.get_mut(text_id);
                        n.value.get_or_insert_default().push_str(&token.text);
                        n.end += added;
                        self.builder.save_last_node(text_id);
                        return None;
                    }
                    // Create new text node inside raw markup
                    let mut n = crate::types::node::OrgNode::new(
                        crate::types::node_type::NodeType::Text,
                        token.start,
                        token.end,
                    );
                    n.value = Some(token.text.clone());
                    let text_id = self.builder.arena.alloc(n);
                    self.builder.arena.append_child(raw_id, text_id);
                    self.builder.save_last_node(text_id);
                    return None;
                }
            }
        }

        // Comment routing: all non-newline tokens while inside_comment.
        if self.ctx.inside_comment && token.kind != TokenKind::NewLine {
            return comment::route(&mut self.builder, &self.ctx, token);
        }

        // Fixed-width routing: all non-newline tokens while inside_fixed_width.
        if self.ctx.inside_fixed_width && token.kind != TokenKind::NewLine {
            return fixed_width::route(&mut self.builder, &self.ctx, token);
        }

        // Inside keyword: route non-newline tokens into keyword node.
        if self.ctx.inside_keyword
            && token.kind != TokenKind::NewLine
            && let Some(kw_id) = self.ctx.last_keyword
        {
            let text_id = self.route_keyword_token(kw_id, token);
            self.builder.save_last_node(text_id);
            return None;
        }

        if token.kind == TokenKind::Text
            && let Some(raw_link) = self.try_raw_link(token)
        {
            return Some(raw_link);
        }

        match token.kind {
            // Hash at line start, after non-list indent, or after block-body whitespace prefix
            // (the last case handles indented #+end_src inside blocks)
            // In list items an indented `#+` keyword (a block) also starts here.
            TokenKind::Hash
                if self.ctx.at_line_start
                    || self.ctx.block.line_only_whitespace
                    || (self.ctx.list.pending_nonlist_indent
                        && !self.ctx.table.inside
                        && (self.ctx.list.nested_lists.is_empty()
                            || keyword::is_keyword_start(self.peek_kind()))) =>
            {
                if keyword::is_keyword_start(self.peek_kind()) {
                    let plus = self.next_token().unwrap();
                    let kw_id =
                        keyword::begin(&mut self.builder, &mut self.ctx, token.start, plus.end);
                    if self.ctx.block.current_body.is_none() {
                        self.builder.attach_to_tree(&self.ctx, kw_id);
                    }
                    let init_id = {
                        use crate::types::node::OrgNode;
                        use crate::types::node_type::NodeType;
                        let mut n = OrgNode::new(NodeType::Text, token.start, plus.end);
                        n.value = Some("#".to_string());
                        let id = self.builder.arena.alloc(n);
                        self.builder.arena.get_mut(id).value = Some("#+".to_string());
                        id
                    };
                    self.builder.arena.append_child(kw_id, init_id);
                    self.builder.save_last_node(init_id);
                    return None;
                }
                if comment::is_comment_start(self.peek_kind()) {
                    let space_tok = self.next_token().unwrap();
                    return comment::begin(&mut self.builder, &mut self.ctx, token, &space_tok);
                }
                // Fix 3: `#notcomment` (no space) → plain text, not unresolved
                self.handle_text(token)
            }
            // Dash at line start: horizontal rule (5+) or list marker (1 + space)
            TokenKind::Dash if self.ctx.at_line_start => self.handle_dash_at_line_start(token),
            TokenKind::Star if self.ctx.at_line_start => self.try_start_headline_after_list(token),
            TokenKind::NewLine => self.handle_newline(token.start),
            TokenKind::Whitespace if self.ctx.at_line_start => {
                self.handle_line_start_whitespace(token)
            }
            TokenKind::Dash | TokenKind::Plus if self.is_unordered_list_marker(token) => {
                self.handle_list_marker(token, format!("{} ", token.text))
            }
            TokenKind::Text if self.is_ordered_dot_marker(token) => {
                self.handle_list_marker(token, format!("{} ", token.text))
            }
            TokenKind::Text if self.is_ordered_paren_marker(token) => {
                self.handle_list_marker(token, format!("{}) ", token.text))
            }
            // Pipe at line start (or indented outside lists): start a table row
            TokenKind::Pipe
                if self.ctx.at_line_start
                    || (self.ctx.list.nested_lists.is_empty()
                        && (self.ctx.list.pending_nonlist_indent
                            || (self.ctx.list.next_indent_node.is_some()
                                && !self.ctx.table.inside))) =>
            {
                let row_indent = Some(self.builder.last_node).filter(|&id| {
                    self.ctx.list.pending_nonlist_indent
                        && self.builder.arena.get(id).is(NodeType::Indent)
                });
                let row_text = self.peek_until_newline();
                if table::is_delimiter_row(&row_text) {
                    let raw = format!("|{}", row_text);
                    let delim_end = self.skip_until_newline();
                    let delim_id = table::create_delimiter(
                        &mut self.builder,
                        &mut self.ctx,
                        &raw,
                        token.start,
                        delim_end,
                    );
                    self.builder.save_last_node(delim_id);
                    return None;
                }
                let row_id = table::begin_row(&mut self.builder, &mut self.ctx, token);
                if let Some(indent_id) = row_indent {
                    table::adopt_row_indent(&mut self.builder, indent_id, row_id);
                }
                let cell_id = table::open_cell(&mut self.builder, &mut self.ctx, token.end);
                self.builder.save_last_node(cell_id);
                None
            }
            // Pipe inside a row: separator → close cell, add operator, open next cell
            TokenKind::Pipe if self.ctx.table.inside && self.ctx.table.current_row.is_some() => {
                // Markup does not cross cell boundaries.
                markup::handle_end_of_line(&mut self.builder, &mut self.ctx);
                table::handle_pipe(&mut self.builder, &mut self.ctx, token);
                if !self.next_is_eol() {
                    let cell_id = table::open_cell(&mut self.builder, &mut self.ctx, token.end);
                    self.builder.save_last_node(cell_id);
                }
                None
            }
            TokenKind::Colon if self.starts_property_line() => self.handle_property_line(token),
            // Colon at line start (or after non-list indent): fixed-width
            TokenKind::Colon
                if (self.ctx.at_line_start
                    || (self.ctx.list.pending_nonlist_indent
                        && self.ctx.list.nested_lists.is_empty()))
                    && !self.ctx.inside_keyword =>
            {
                if self.peek_kind() == Some(TokenKind::Whitespace) {
                    let space_end = self
                        .tokens
                        .get(self.cursor)
                        .map(|t| t.end)
                        .unwrap_or(token.end + 1);
                    self.cursor += 1; // consume the whitespace
                    fixed_width::begin(&mut self.builder, &mut self.ctx, token.start, space_end)
                } else {
                    self.handle_text(token)
                }
            }
            TokenKind::Colon if let Some(tag_id) = self.list_tag_text(token.start) => {
                Some(self.handle_list_tag(tag_id, token.start))
            }
            TokenKind::Star if self.ctx.last_value_was_newline => {
                self.try_start_headline_after_list(token)
            }
            TokenKind::Text if self.ctx.inside_headline => self.handle_headline_text(token),
            TokenKind::Text if self.should_try_line_keyword() => self.handle_line_keyword(token),
            TokenKind::OpenBracket => self.try_footnote_def_or_bracket(token),
            TokenKind::CloseBracket => self.handle_text(token),
            TokenKind::AngleOpen => self.handle_angle_open_or_target(token),
            TokenKind::AngleClose => self.handle_text(token),
            TokenKind::Text | TokenKind::Whitespace => self.handle_text_after_list_exit(token),
            TokenKind::Underscore => self.try_sub_or_markup(token),
            TokenKind::Star
            | TokenKind::Slash
            | TokenKind::Plus
            | TokenKind::Tilde
            | TokenKind::Equal => self.handle_markup_token(token),
            // General colon (not at line start, not list tag): plain text
            TokenKind::Colon => self.handle_text(token),
            // Backslash at line start: possible LaTeX environment
            TokenKind::Backslash if self.ctx.at_line_start => {
                self.handle_backslash_at_line_start(token)
            }
            // Backslash not at line start: possible entity
            TokenKind::Backslash => self.handle_backslash_inline(token),
            // All other tokens (Dash not at line-start, Pipe not in table,
            // Dollar, OpenBrace, CloseBrace, etc.) → merge into adjacent text
            // But first try inline objects on specific token types.
            TokenKind::At => self.try_inline_or_text(token, inline_objects::try_export_snippet),
            TokenKind::Dollar => self.try_inline_or_text(token, inline_objects::try_latex_fragment),
            TokenKind::OpenBrace => self.try_inline_or_text(token, inline_objects::try_macro),
            TokenKind::Caret => self.try_sub_superscript(token, NodeType::Superscript),
            _ => self.handle_text(token),
        }
    }

    /// A line that is not deeper than any bullet ends the lists, except inside
    /// a block body: the block is one element of its item, as in Org.
    fn should_exit_list_now(&self, token: &Token) -> bool {
        self.ctx.last_value_was_newline
            && self.ctx.block.current_body.is_none()
            && self.ctx.list.next_indent_node.is_none()
            && !self.ctx.list.nested_lists.is_empty()
            && !matches!(token.kind, TokenKind::NewLine | TokenKind::Whitespace)
            && !self.is_any_list_marker(token)
    }

    fn is_any_list_marker(&self, token: &Token) -> bool {
        self.is_unordered_list_marker(token)
            || self.is_ordered_dot_marker(token)
            || self.is_ordered_paren_marker(token)
    }

    fn handle_line_start_whitespace(&mut self, token: &Token) -> Option<NodeId> {
        if list::is_list_operator_next(self.peek_text()) {
            let indent_id = self.builder.create_indent_node(&token.text, token.start);
            self.ctx.list.next_indent_node = Some(indent_id);
            return None;
        }

        let indent_id = self.builder.create_indent_node(&token.text, token.start);
        Some(self.prepare_nonlist_indent(indent_id))
    }

    fn prepare_nonlist_indent(&mut self, indent_id: NodeId) -> NodeId {
        if !self.ctx.list.nested_lists.is_empty() {
            self.route_indented_line_into_lists(indent_id);
        }
        // Fix 6: track non-list indent so `#`/`:` can start comment/fixed-width after indent
        self.ctx.list.pending_nonlist_indent = true;
        indent_id
    }

    /// An indented non-bullet line goes to the item its indent continues, as
    /// in Org; a blank line keeps the current item (the blank-line rule decides
    /// at its newline).
    fn route_indented_line_into_lists(&mut self, indent_id: NodeId) {
        let line = self
            .builder
            .line_from(self.builder.arena.get(indent_id).start);
        let Some(indent) = list::continuation_indent(&line) else {
            self.builder.get_or_create_section(&mut self.ctx);
            return;
        };
        if let Some(section_id) = list::continue_lists_at(&mut self.builder, &mut self.ctx, indent)
        {
            self.builder.save_last_node(section_id);
        }
    }

    /// An indent held back for a possible list bullet is a regular indent when
    /// no bullet follows (`  +` without a space).
    fn release_unused_list_indent(&mut self, token: &Token) {
        if self.ctx.list.next_indent_node.is_none() || self.is_any_list_marker(token) {
            return;
        }
        let Some(indent_id) = self.ctx.list.next_indent_node.take() else {
            return;
        };
        let indent_id = self.prepare_nonlist_indent(indent_id);
        self.attach_created_node(Some(indent_id));
    }

    fn is_unordered_list_marker(&self, token: &Token) -> bool {
        (self.ctx.at_line_start || self.ctx.list.next_indent_node.is_some())
            && matches!(token.kind, TokenKind::Dash | TokenKind::Plus)
            && self.is_marker_space_at(0)
    }

    fn is_ordered_dot_marker(&self, token: &Token) -> bool {
        (self.ctx.at_line_start || self.ctx.list.next_indent_node.is_some())
            && token.kind == TokenKind::Text
            && token.text.ends_with('.')
            && token.text.len() > 1
            && token.text[..token.text.len() - 1]
                .chars()
                .all(|character| character.is_ascii_digit())
            && self.is_marker_space_at(0)
    }

    fn is_ordered_paren_marker(&self, token: &Token) -> bool {
        (self.ctx.at_line_start || self.ctx.list.next_indent_node.is_some())
            && token.kind == TokenKind::Text
            && token
                .text
                .chars()
                .all(|character| character.is_ascii_digit())
            && self.peek_kind() == Some(TokenKind::CloseParen)
            && self.is_marker_space_at(1)
    }

    /// `operator` is the canonical bullet with a trailing space; the node gets
    /// the bullet as written, with its real separator (space or tab).
    fn handle_list_marker(&mut self, token: &Token, operator: String) -> Option<NodeId> {
        if !list::is_list_operator(&operator) {
            return None;
        }
        let separator = self.consume_list_operator_tail(token);
        let written = format!("{}{separator}", &operator[..operator.len() - 1]);
        Some(list::handle(
            &mut self.builder,
            &mut self.ctx,
            &written,
            token.start,
        ))
    }

    /// Consume the bullet's `)` and one separator character; the rest of the
    /// whitespace starts the item title, as in TS. Returns the separator.
    fn consume_list_operator_tail(&mut self, token: &Token) -> char {
        if token.kind == TokenKind::Text && self.peek_kind() == Some(TokenKind::CloseParen) {
            self.cursor += 1;
        }
        let Some(space) = self
            .is_marker_space_at(0)
            .then(|| self.tokens[self.cursor].clone())
        else {
            return ' ';
        };
        self.consume_tokens_until(token, space.start + 1);
        space.text.chars().next().unwrap_or(' ')
    }

    /// Org Syntax: a bullet is followed by a space or a tab.
    fn is_marker_space_at(&self, offset: usize) -> bool {
        self.peek_token_at(offset).is_some_and(|next| {
            next.kind == TokenKind::Whitespace && next.text.starts_with([' ', '\t'])
        })
    }

    /// The title text a `::` at `start` closes as a list tag: only in the
    /// first line of an unordered item, after text with a name before it.
    fn list_tag_text(&self, start: usize) -> Option<NodeId> {
        if self.peek_kind() != Some(TokenKind::Colon) || !self.ctx.list.inside_list_item {
            return None;
        }
        let rest = &self.input[start..];
        let before = self.input[..start].chars().next_back();
        if !list::is_tag_separator(before, rest) || list::has_later_tag_separator(rest) {
            return None;
        }
        let text_id = self.builder.last_node;
        let text = self.builder.arena.get(text_id);
        let has_name = text
            .value
            .as_deref()
            .is_some_and(|name| !name.trim().is_empty());
        let in_title = text
            .parent
            .is_some_and(|title_id| list::is_unordered_item_title(&self.builder.arena, title_id));
        (text.is(NodeType::Text) && has_name && in_title).then_some(text_id)
    }

    fn handle_list_tag(&mut self, tag_id: NodeId, start: usize) -> NodeId {
        self.cursor += 1;
        list::handle_list_tag(&mut self.builder, tag_id, start)
    }

    fn try_start_headline_after_list(&mut self, token: &Token) -> Option<NodeId> {
        list::exit_if_not_list(&mut self.builder, &mut self.ctx);
        self.try_start_headline(token)
    }

    fn handle_text_after_list_exit(&mut self, token: &Token) -> Option<NodeId> {
        list::exit_if_not_list(&mut self.builder, &mut self.ctx);
        self.handle_text(token)
    }

    fn try_start_headline(&mut self, token: &Token) -> Option<NodeId> {
        // A headline closes any open footnote definition
        if self.ctx.current_footnote_def.is_some() {
            footnote::close(&mut self.builder, &mut self.ctx, token.start);
        }
        match headline::try_begin(&mut self.builder, &mut self.ctx, token) {
            headline::HeadlineState::Pending => None,
            headline::HeadlineState::Confirmed(id) => Some(id),
            headline::HeadlineState::NotHeadline => {
                Some(self.builder.create_unresolved(&token.text, token.start))
            }
        }
    }

    fn handle_headline_text(&mut self, token: &Token) -> Option<NodeId> {
        headline::try_todo_keyword(&mut self.builder, &self.ctx, &self.config, token)
            .or_else(|| self.handle_text(token))
    }

    /// `CLOCK:` and planning keywords start a line, possibly after an indent.
    fn should_try_line_keyword(&self) -> bool {
        self.ctx.at_line_start || self.ctx.list.pending_nonlist_indent
    }

    fn handle_line_keyword(&mut self, token: &Token) -> Option<NodeId> {
        let keyword_token = self.keyword_token(token);
        let node_id = if planning::is_planning_keyword(&keyword_token.text) {
            Some(self.handle_planning_keyword(&keyword_token))
        } else {
            clock::handle(&mut self.builder, &mut self.ctx, &keyword_token)
        };

        if node_id.is_some() && self.peek_kind() == Some(TokenKind::Colon) {
            self.cursor += 1;
        }

        node_id.or_else(|| self.handle_text_after_list_exit(token))
    }

    /// Org and TS: the planning line is the first line of a headline section;
    /// anywhere else a planning keyword stands alone.
    fn handle_planning_keyword(&mut self, token: &Token) -> NodeId {
        if self.is_first_line_of_headline_section()
            && let Some(planning_id) = planning::handle(&mut self.builder, &mut self.ctx, token)
        {
            return planning_id;
        }
        planning::standalone_keyword(&mut self.builder, token)
    }

    fn is_first_line_of_headline_section(&self) -> bool {
        let Some(section_id) = self.ctx.last_section else {
            return false;
        };
        let section = self.builder.arena.get(section_id);
        let owner_is_headline = section
            .parent
            .is_some_and(|owner| self.builder.arena.get(owner).is(NodeType::Headline));
        owner_is_headline
            && section
                .children
                .iter()
                .all(|&child| self.builder.arena.get(child).is(NodeType::Indent))
    }

    fn keyword_token(&self, token: &Token) -> Token {
        if self.peek_kind() != Some(TokenKind::Colon) {
            return token.clone();
        }

        let mut keyword = token.clone();
        keyword.text.push(':');
        keyword.end += 1;
        keyword
    }

    fn handle_open_bracket(&mut self, token: &Token) -> Option<NodeId> {
        if let Some(link_id) = link::handle_open_bracket(&mut self.builder, &mut self.ctx, token) {
            self.consume_to_node_end(link_id);
            return Some(link_id);
        }

        if let Some(date_id) = date::try_parse_date(&mut self.builder, &mut self.ctx, token) {
            self.consume_to_node_end(date_id);
            self.ctx.last_closed_date = Some(date_id);
            if self.attach_date_to_line(date_id) {
                return None;
            }
            return Some(date_id);
        }

        if let Some(end) = self.builder.find_closing(token.start, ']') {
            if let Some(node_id) =
                bracket::parse_single_bracket(&mut self.builder, token.start, end)
            {
                self.consume_to_node_end(node_id);
                return Some(node_id);
            }
            return Some(self.consume_plain_bracket(token.start, end));
        }

        let scan_limit = self.builder.input_len();
        let line_end = self.input[token.start..scan_limit]
            .find('\n')
            .map_or(scan_limit, |offset| token.start + offset);
        Some(self.consume_plain_bracket(token.start, line_end))
    }

    /// `<` — try radio-target/target first, then date parsing.
    fn handle_angle_open_or_target(&mut self, token: &Token) -> Option<NodeId> {
        // Try diary sexp <%%(...)> first
        if let Some(id) = inline_objects::try_diary_sexp(&mut self.builder, token) {
            let end = self.builder.arena.get(id).end;
            self.consume_tokens_until(token, end);
            return Some(id);
        }
        // Try <<<radio>>> or <<target>> before date parsing
        if let Some(id) = inline_objects::try_target(&mut self.builder, token) {
            let end = self.builder.arena.get(id).end;
            self.consume_tokens_until(token, end);
            return Some(id);
        }
        self.handle_angle_open(token)
    }

    fn handle_angle_open(&mut self, token: &Token) -> Option<NodeId> {
        let node_id = date::try_parse_date(&mut self.builder, &mut self.ctx, token)
            .or_else(|| self.handle_text(token));

        if let Some(id) = node_id
            && self.is_date_node(id)
        {
            self.consume_to_node_end(id);
            self.ctx.last_closed_date = Some(id);
            if self.attach_date_to_line(id) {
                return None;
            }
        }

        node_id
    }

    fn attach_date_to_line(&mut self, date_id: NodeId) -> bool {
        if self.ctx.current_planning.is_some() {
            planning::attach_child(&mut self.builder, &self.ctx, date_id);
        } else if self.ctx.current_clock.is_some() {
            clock::attach_child(&mut self.builder, &self.ctx, date_id);
        } else {
            return false;
        }
        self.builder.save_last_node(date_id);
        true
    }

    fn consume_to_node_end(&mut self, node_id: NodeId) {
        let end = self.builder.arena.get(node_id).end;
        self.consume_tokens_through(end);
    }

    fn consume_plain_bracket(&mut self, start: usize, end: usize) -> NodeId {
        let raw = self.input[start..end].to_string();
        self.consume_tokens_through(end);
        self.builder.upsert_text_or_create(&raw, start)
    }

    fn consume_tokens_through(&mut self, end: usize) {
        self.buffer_through(end);
        self.skip_tokens_to(end);
    }

    fn is_date_node(&self, node_id: NodeId) -> bool {
        let node = self.builder.arena.get(node_id);
        node.is(crate::types::node_type::NodeType::Date)
            || node.is(crate::types::node_type::NodeType::DateRange)
    }

    /// The source character before `position`: markup borders depend on the
    /// text, not on token boundaries (a list bullet consumes its space).
    fn source_char_before(&self, position: usize) -> Option<String> {
        self.input[..position].chars().next_back().map(String::from)
    }

    fn handle_markup_token(&mut self, token: &Token) -> Option<NodeId> {
        let prev_text = self.source_char_before(token.start);
        let next_text = self.peek_text().map(str::to_string);
        markup::handle(
            &mut self.builder,
            &mut self.ctx,
            token,
            prev_text.as_deref(),
            next_text.as_deref(),
        )
        .or_else(|| self.handle_text(token))
    }

    fn try_raw_link(&mut self, token: &Token) -> Option<NodeId> {
        let remaining = &self.input[token.start..self.builder.input_len()];
        let url_len = link::network_url_len(remaining)?;
        let raw = remaining[..url_len].trim_end_matches(['.', ',', ';', '!', '?']);
        let end = token.start + raw.len();
        let node = crate::types::node::OrgNode::new_with_value(
            NodeType::RawLink,
            token.start,
            end,
            raw.to_string(),
        );
        let node_id = self.builder.arena.alloc(node);
        self.consume_tokens_until(token, end);
        Some(node_id)
    }

    /// Consume the tokens an object built from `current` covers up to `end`.
    /// Source after `end` in a straddling token (the current or the next one)
    /// stays in the stream, so it is still parsed instead of being lost.
    fn consume_tokens_until(&mut self, current: &Token, end: usize) {
        // Objects such as export snippets may span lines (Org Syntax).
        self.buffer_through(end);
        if current.end > end {
            let tail = current.text[end - current.start..].to_string();
            let tail_token = Token::new(current.kind, end, current.end, tail);
            self.tokens.insert(self.cursor, tail_token);
            return;
        }
        self.skip_tokens_to(end);
    }

    /// Skip tokens that end by `end`; a token straddling `end` keeps its tail.
    fn skip_tokens_to(&mut self, end: usize) {
        while self
            .tokens
            .get(self.cursor)
            .is_some_and(|next| next.end <= end)
        {
            self.cursor += 1;
        }
        let Some(next) = self.tokens.get_mut(self.cursor) else {
            return;
        };
        if next.start >= end {
            return;
        }
        next.text = next.text[end - next.start..].to_string();
        next.start = end;
    }

    fn handle_text(&mut self, token: &Token) -> Option<NodeId> {
        // Intercept inline objects that start with text tokens.
        // We check the RAW INPUT from token.start (not token.text) because the
        // tokenizer splits e.g. `src_python` into `src` + `_` + `python`.
        let raw_at_pos = &self.input[token.start..];
        if raw_at_pos.starts_with("src_")
            && let Some(id) = inline_objects::try_inline_src(&mut self.builder, token)
        {
            let end = self.builder.arena.get(id).end;
            self.consume_tokens_until(token, end);
            return Some(id);
        }
        if raw_at_pos.starts_with("call_")
            && let Some(id) = inline_objects::try_inline_babel_call(&mut self.builder, token)
        {
            let end = self.builder.arena.get(id).end;
            self.consume_tokens_until(token, end);
            return Some(id);
        }
        self.builder.upsert_text(&token.text, token.start)
    }

    fn attach_created_node(&mut self, node_id: Option<NodeId>) {
        let Some(id) = node_id else { return };
        // If inside a planning line, Date/DateRange nodes go into the planning
        // container rather than the section/paragraph.
        if self.ctx.current_planning.is_some() {
            use crate::types::node_type::NodeType;
            let node = self.builder.arena.get(id);
            if node.is(NodeType::Date) || node.is(NodeType::DateRange) {
                planning::attach_child(&mut self.builder, &self.ctx, id);
                self.builder.save_last_node(id);
                return;
            }
        }
        // If inside a footnote definition body, append content to the definition node.
        if let Some(def_id) = self.ctx.current_footnote_def {
            // The definition node itself: attach to tree normally (parent = root/section).
            if id == def_id {
                self.builder.attach_to_tree(&self.ctx, id);
                self.builder.save_last_node(id);
                return;
            }
            use crate::types::node_type::NodeType;
            let node_type = self.builder.arena.get(id).node_type;
            // Structural element → close definition, then attach at outer level.
            if matches!(
                node_type,
                NodeType::Headline
                    | NodeType::SrcBlock
                    | NodeType::QuoteBlock
                    | NodeType::ExampleBlock
                    | NodeType::VerseBlock
                    | NodeType::CommentBlock
                    | NodeType::CustomBlock
                    | NodeType::DynamicBlock
                    | NodeType::FootnoteDefinition
            ) {
                let node_start = self.builder.arena.get(id).start;
                footnote::close(&mut self.builder, &mut self.ctx, node_start);
                self.builder.attach_to_tree(&self.ctx, id);
                self.builder.save_last_node(id);
                return;
            }
            // Already has a parent (e.g. markup finalization): just update end and save.
            if self.builder.arena.get(id).parent.is_some() {
                let node_end = self.builder.arena.get(id).end;
                self.builder.arena.get_mut(def_id).end = node_end;
                self.builder.save_last_node(id);
                return;
            }
            // Open markup other than this node itself would claim it → use normal routing.
            let has_other_markup = self.ctx.markup.stack.iter().any(|(mid, _)| *mid != id);
            if has_other_markup {
                self.builder.attach_to_tree(&self.ctx, id);
                self.builder.save_last_node(id);
                return;
            }
            // Route into footnote definition body.
            let node_end = self.builder.arena.get(id).end;
            self.builder.arena.append_child(def_id, id);
            self.builder.arena.get_mut(def_id).end = node_end;
            self.builder.save_last_node(id);
            return;
        }
        self.builder.attach_to_tree(&self.ctx, id);
        self.builder.save_last_node(id);
    }

    /// Returns None when newline is a block-structural separator (should not be attached)
    fn handle_newline(&mut self, start: usize) -> Option<NodeId> {
        markup::handle_end_of_line(&mut self.builder, &mut self.ctx);
        comment::end_of_line(&mut self.ctx);
        fixed_width::end_of_line(&mut self.ctx);
        let line_start = self.input[..start].rfind('\n').map_or(0, |index| index + 1);
        let line = self.input[line_start..start].to_string();
        let next_line = self.builder.line_from(start + 1);
        if let Some(section_id) =
            list::check_list_ended(&mut self.builder, &mut self.ctx, [&line, &next_line])
        {
            self.move_blank_line_indent(section_id, line_start);
            let newline_id = self.builder.create_newline(start);
            self.builder.arena.append_child(section_id, newline_id);
            self.builder.save_last_node(newline_id);
            return None;
        }
        planning::close(&mut self.builder, &mut self.ctx);
        clock::close(&mut self.builder, &mut self.ctx);
        // Close footnote definition on blank line (last_value_was_newline = second consecutive newline)
        if self.ctx.current_footnote_def.is_some() && self.ctx.last_value_was_newline {
            footnote::close(&mut self.builder, &mut self.ctx, start);
        }
        let block_transition = self.flush_keyword_if_pending();
        // After opening a block: insert newLine BEFORE the BlockBody
        // (between BlockHeader and BlockBody), matching JS structure.
        // After closing a block: newLine goes after BlockFooter (handled normally).
        if block_transition && let Some(block_id) = self.ctx.block.block_begin {
            // Find position of BlockBody in block's children and insert newLine before it.
            let nl_id = self.builder.create_newline(start);
            let body_pos = {
                use crate::types::node_type::NodeType;
                self.builder
                    .arena
                    .get(block_id)
                    .children
                    .iter()
                    .position(|&cid| self.builder.arena.get(cid).is(NodeType::BlockBody))
            };
            let block_children = &mut self.builder.arena.get_mut(block_id).children;
            match body_pos {
                Some(idx) => block_children.insert(idx, nl_id),
                None => block_children.push(nl_id),
            }
            self.builder.arena.get_mut(nl_id).parent = Some(block_id);
            self.builder.arena.get_mut(block_id).end = start + 1;
            self.builder.save_last_node(nl_id);
        }
        // The newline after a keyword line that stayed inside the block body.
        if !block_transition && self.ctx.block.current_body.is_some() {
            let newline = Token::new(TokenKind::NewLine, start, start + 1, "\n".to_string());
            return block::route_to_body(&mut self.builder, &self.ctx, &newline);
        }
        if self.ctx.inside_headline {
            self.finalize_open_title();
            // Attach newline into headline title BEFORE creating section.
            // attach_to_tree uses inside_headline=true to route to title.
            let nl_id = self.builder.create_newline(start);
            self.builder.attach_to_tree(&self.ctx, nl_id);
            self.builder.save_last_node(nl_id);
            // Now transition to section
            self.builder.get_or_create_section(&mut self.ctx);
            self.ctx.inside_headline = false;
            self.ctx.inside_keyword = false;
            return None; // newline already attached
        }
        if block_transition {
            // When we OPENED a block (block_begin is Some), the newLine is already
            // inserted inside the block (between header and body) — suppress here.
            // When we CLOSED a block (block_begin is None), emit the newLine
            // normally at the parent level (matching JS behaviour).
            if self.ctx.block.block_begin.is_some() {
                return None;
            }
            // Fall through: emit newLine at parent level after block close.
        }
        // Table: end current row and route newline as a direct child of Table.
        // A blank line (last_value_was_newline) exits the table instead.
        if self.ctx.table.inside {
            if self.ctx.last_value_was_newline {
                table::exit(&mut self.ctx);
                // fall through and emit newline normally
            } else {
                if self.ctx.table.current_row.is_some() {
                    table::end_row(&mut self.builder, &mut self.ctx, start);
                }
                // As in TS, only a newline between rows belongs to the table.
                if !self.next_line_is_table_row(start) {
                    return self.close_table_before_newline(start);
                }
                if let Some(table_id) = self.ctx.table.current_table {
                    let nl_id = self.builder.create_newline(start);
                    self.builder.arena.append_child(table_id, nl_id);
                    self.builder.arena.get_mut(table_id).end = start + 1;
                    self.builder.save_last_node(nl_id);
                    return None; // already attached
                }
            }
        }
        // NOTE: inside_list_item is reset in handle_token AFTER attach_created_node
        // so the newline is correctly routed into listItem.title first.
        Some(self.builder.create_newline(start))
    }

    /// The spaces of a blank line that continues a list item go with its
    /// newline into that item's section.
    fn move_blank_line_indent(&mut self, section_id: NodeId, line_start: usize) {
        let indent_id = self.builder.last_node;
        let indent = self.builder.arena.get(indent_id);
        let Some(parent_id) = indent.parent else {
            return;
        };
        if !indent.is(NodeType::Indent) || indent.start != line_start || parent_id == section_id {
            return;
        }
        let arena = &mut self.builder.arena;
        arena
            .get_mut(parent_id)
            .children
            .retain(|&id| id != indent_id);
        arena.append_child(section_id, indent_id);
        section::drop_if_empty(arena, parent_id);
    }

    /// Leave the table and attach the newline after it to the table's parent
    /// directly: parent matching would depend on whether the next token is
    /// already buffered, which differs after `stop_at` / resume.
    fn close_table_before_newline(&mut self, start: usize) -> Option<NodeId> {
        let table_parent = self
            .ctx
            .table
            .current_table
            .and_then(|table_id| self.builder.arena.get(table_id).parent);
        table::exit(&mut self.ctx);
        let newline_id = self.builder.create_newline(start);
        let Some(parent_id) = table_parent else {
            return Some(newline_id);
        };
        self.builder.arena.append_child(parent_id, newline_id);
        self.builder.save_last_node(newline_id);
        None
    }

    /// True when the newline at `newline` stays in the table, as in TS: the
    /// next line is a row (optionally indented) or the input ends here. Reads
    /// the source, so the answer does not depend on buffered tokens.
    fn next_line_is_table_row(&self, newline: usize) -> bool {
        let rest = &self.input[newline + 1..];
        rest.is_empty() || rest.trim_start_matches([' ', '\t']).starts_with('|')
    }

    fn finish_token(&mut self, token_kind: TokenKind, token_text: &str) {
        self.ctx.current_token_text = None;
        self.ctx.prev_token_text = Some(token_text.to_string());
        self.ctx.last_value_was_newline = token_kind == TokenKind::NewLine;
        self.ctx.at_line_start = token_kind == TokenKind::NewLine;
        // Clear pending_nonlist_indent after any non-whitespace token consumes it
        if !matches!(token_kind, TokenKind::Whitespace) {
            self.ctx.list.pending_nonlist_indent = false;
        }
    }

    /// Finalize any pending keyword and apply block begin/end.
    /// Returns true if a block transition happened (newline should be suppressed).
    fn flush_keyword_if_pending(&mut self) -> bool {
        let pending_keyword = self
            .ctx
            .inside_keyword
            .then_some(self.ctx.last_keyword)
            .flatten();
        let signal = keyword::end_of_line(&mut self.builder, &mut self.ctx);
        // Inside a block body only its own `#+end_` is structure; any other
        // `#+…` line (a nested `#+begin_`, `#+CALL:`, keywords) is body text.
        let closes_block = matches!(signal, keyword::EndOfLineSignal::BlockEnd(_));
        if self.ctx.block.current_body.is_some() && !closes_block {
            if let Some(kw_id) = pending_keyword {
                self.route_detached_keyword_to_body(kw_id);
            }
            return false;
        }
        match signal {
            keyword::EndOfLineSignal::BlockBegin(kw_id) => {
                // A block without its `#+end_` is a plain keyword line (Org, TS).
                if !self.block_closes(kw_id) {
                    let line = keyword::collect_text(&self.builder, kw_id);
                    block::set_keyword_line(&mut self.builder, kw_id, &line);
                    self.ctx.last_keyword = None;
                    return false;
                }
                block::begin(&mut self.builder, &mut self.ctx, kw_id);
                true
            }
            keyword::EndOfLineSignal::BlockEnd(kw_id) => {
                let open = self.ctx.block.block_begin.zip(self.ctx.block.current_body);
                block::end(&mut self.builder, &mut self.ctx, kw_id);
                if let Some((block_id, body_id)) = open {
                    self.parse_block_body(block_id, body_id);
                }
                true
            }
            keyword::EndOfLineSignal::BabelCall(kw_id) => {
                keyword::finalize_babel_call(&mut self.builder, kw_id);
                // The node is already attached to the tree; just update its type.
                false
            }
            keyword::EndOfLineSignal::None => false,
        }
    }

    /// A `#+…` line inside a block that does not close it is body text; it was
    /// held back (not attached) until the end of the line decided that.
    fn route_detached_keyword_to_body(&mut self, kw_id: NodeId) {
        if self.builder.arena.get(kw_id).parent.is_some() || self.ctx.block.current_body.is_none() {
            return;
        }
        let text = keyword::collect_text(&self.builder, kw_id);
        let start = self.builder.arena.get(kw_id).start;
        let line = Token::new(TokenKind::Text, start, start + text.len(), text);
        if let Some(text_id) = block::route_to_body(&mut self.builder, &self.ctx, &line) {
            self.builder.save_last_node(text_id);
        }
    }

    fn block_closes(&mut self, kw_id: NodeId) -> bool {
        let text = keyword::collect_text(&self.builder, kw_id);
        let Some(name) = block::extract_block_name(&text) else {
            return true;
        };
        let start = self.builder.arena.get(kw_id).start;
        let input = &self.input;
        self.block_index
            .get_or_insert_with(|| crate::parser::block_index::BlockIndex::new(input))
            .has_closing(&name, start)
    }

    /// An open block has no `#+end_` before `until` (EOF or a headline): turn
    /// it back into its keyword line and parse the body again as ordinary
    /// content, in the same context. Its name cannot open a block again
    /// before `until`, so nested unclosed begins are reparsed once.
    fn rewind_unclosed_block(&mut self, until: usize) -> bool {
        let name = self.ctx.block.block_begin_name.clone();
        let body_start = self.ctx.block.body_line_start;
        let Some(resume_after) = block::collapse_unclosed(&mut self.builder, &mut self.ctx) else {
            return false;
        };
        if let Some(name) = name {
            self.ctx.block.unclosable.push((name, until));
        }
        self.tokens.clear();
        self.cursor = 0;
        self.tokenized_until = body_start;
        self.parsed_byte_pos = body_start;
        self.ctx.at_line_start = true;
        self.ctx.last_value_was_newline = true;
        self.ctx.block.line_only_whitespace = false;
        self.builder.save_last_node(resume_after);
        self.rewound = true;
        true
    }

    /// Extract priority and tags from the title of the headline being parsed.
    fn finalize_open_title(&mut self) {
        let mut node_id = self.builder.last_node;
        let title_id = loop {
            let node = self.builder.arena.get(node_id);
            if node.is(NodeType::Headline) {
                break node.title;
            }
            match node.parent {
                Some(parent_id) => node_id = parent_id,
                None => break None,
            }
        };
        if let Some(title_id) = title_id {
            headline::finalize_title(&mut self.builder, title_id);
        }
    }

    fn handle_end_of_file(&mut self) {
        headline::flush_pending_stars(&mut self.builder, &mut self.ctx);
        markup::handle_end_of_line(&mut self.builder, &mut self.ctx);
        // A last line without a newline is finished like any other line.
        if self.ctx.inside_headline {
            self.finalize_open_title();
        }
        planning::close(&mut self.builder, &mut self.ctx);
        clock::close(&mut self.builder, &mut self.ctx);
        self.flush_keyword_if_pending();
        self.builder.arena.root_mut().end = self.input.len();
        self.builder.last_pos = self.input.len();
    }

    // ── Phase 9 element helpers ───────────────────────────────────────────────

    /// `-----` (5+ dashes) at line start → horizontal rule; else list or unresolved.
    fn handle_dash_at_line_start(&mut self, token: &Token) -> Option<NodeId> {
        let extra = self.count_consecutive_kind_at_cursor(TokenKind::Dash);
        let total = 1 + extra;
        if total >= 5 {
            // Fix 4: only valid HR when nothing non-whitespace follows on the same line
            let after_dashes_text: String = self.tokens[self.cursor + extra..]
                .iter()
                .take_while(|t| t.kind != TokenKind::NewLine)
                .map(|t| t.text.as_str())
                .collect();
            if after_dashes_text.trim().is_empty() {
                for _ in 0..extra {
                    self.cursor += 1;
                }
                // Trailing whitespace belongs to the rule line (Org Syntax).
                let mut end = token.start + total;
                while let Some(space) = self
                    .tokens
                    .get(self.cursor)
                    .filter(|next| next.kind == TokenKind::Whitespace)
                {
                    end = space.end;
                    self.cursor += 1;
                }
                let raw = self.input[token.start..end].to_string();
                return horizontal_rule::create(
                    &mut self.builder,
                    &self.ctx,
                    token.start,
                    end,
                    &raw,
                );
            }
            // Has trailing text: emit the dashes as regular text and let rest process normally
            for _ in 0..extra {
                self.cursor += 1;
            }
            let raw = "-".repeat(total);
            return Some(self.builder.upsert_text_or_create(&raw, token.start));
        }
        if total == 1 && self.is_marker_space_at(0) {
            return self.handle_list_marker(token, format!("{} ", token.text));
        }
        // Dashes that are neither a rule nor a bullet are text, as in TS.
        for _ in 0..extra {
            self.cursor += 1;
        }
        let raw = "-".repeat(total);
        Some(self.builder.upsert_text_or_create(&raw, token.start))
    }

    /// Count how many consecutive tokens of `kind` start at `self.cursor`.
    fn count_consecutive_kind_at_cursor(&self, kind: TokenKind) -> usize {
        self.tokens[self.cursor..]
            .iter()
            .take_while(|t| t.kind == kind)
            .count()
    }

    /// `\begin{...}` at line start → LaTeX env; otherwise try entity.
    /// `\(…\)` / `\[…\]` LaTeX fragment at a backslash, if any.
    fn try_latex_fragment_at(&mut self, token: &Token) -> Option<NodeId> {
        let id = inline_objects::try_latex_fragment(&mut self.builder, token)?;
        let end = self.builder.arena.get(id).end;
        self.consume_tokens_until(token, end);
        Some(id)
    }

    /// A closed `\begin{…}` environment wins; otherwise the line start is
    /// parsed like any other backslash.
    fn handle_backslash_at_line_start(&mut self, token: &Token) -> Option<NodeId> {
        let rest = self.peek_until_newline();
        if rest.starts_with("begin{")
            && let Some((id, _end_pos)) =
                latex_env::try_handle(&mut self.builder, &self.ctx, token.start)
        {
            self.consume_to_node_end(id);
            self.builder.save_last_node(id);
            return None;
        }
        if let Some(id) = self.try_latex_fragment_at(token) {
            return Some(id);
        }
        self.handle_backslash_entity_or_unresolved(token)
    }

    /// `\word` not at line start: entity if known, else unresolved.
    /// Try an inline-object parser first; fall back to handle_text.
    fn try_inline_or_text<F>(&mut self, token: &Token, f: F) -> Option<NodeId>
    where
        F: FnOnce(&mut AstBuilder, &Token) -> Option<NodeId>,
    {
        if let Some(id) = f(&mut self.builder, token) {
            let end = self.builder.arena.get(id).end;
            self.consume_tokens_until(token, end);
            Some(id)
        } else {
            self.handle_text(token)
        }
    }

    /// `[` — try footnote reference first, then regular bracket/link handling.
    /// `[` at line-start — try footnote definition (greater element) first.
    fn try_footnote_def_or_bracket(&mut self, token: &Token) -> Option<NodeId> {
        if self.ctx.at_line_start {
            // Close any open footnote definition first (new line-start element starts here)
            if self.ctx.current_footnote_def.is_some() {
                footnote::close(&mut self.builder, &mut self.ctx, token.start);
            }
            if let Some(start) = footnote::try_begin(
                &mut self.builder,
                &mut self.ctx,
                token,
                &self.tokens,
                self.cursor,
            ) {
                self.cursor += start.skip;
                return Some(start.node_id);
            }
        }
        self.try_footnote_or_bracket(token)
    }

    fn try_footnote_or_bracket(&mut self, token: &Token) -> Option<NodeId> {
        // Only attempt footnote reference when not inside a block body or keyword
        if self.ctx.block.current_body.is_none()
            && !self.ctx.inside_keyword
            && let Some(id) = inline_objects::try_footnote_ref(&mut self.builder, token)
        {
            let end = self.builder.arena.get(id).end;
            self.consume_tokens_until(token, end);
            return Some(id);
        }
        // Fall through to existing open-bracket handler (links, statistics cookies, etc.)
        self.handle_open_bracket(token)
    }

    /// `_` — try subscript first (only when previous token is non-whitespace),
    /// otherwise fall back to underline markup.
    fn try_sub_or_markup(&mut self, token: &Token) -> Option<NodeId> {
        // Don't treat `_` as sub/markup if it's part of `src_LANG{...}` or `call_NAME(...)`
        if let Some(id) = self.try_rewind_inline_src_or_call(token) {
            return Some(id);
        }
        // The markup fallback must not follow `try_sub_superscript`, whose own
        // text fallback already stores the `_`.
        if self.is_valid_sub_superscript_pre(token)
            && let Some(id) = self.try_sub_superscript_object(token, NodeType::Subscript)
        {
            return Some(id);
        }
        self.handle_markup_token(token)
    }

    /// If `_` is part of `src_LANG{...}` or `call_NAME(...)`, rewind the preceding
    /// text node, remove it from the tree, and re-parse as inline src/call.
    fn try_rewind_inline_src_or_call(&mut self, token: &Token) -> Option<NodeId> {
        if token.start == 0 {
            return None;
        }
        let bytes = self.input.as_bytes();
        // Find start of the word immediately before `_`
        let mut word_start = token.start;
        while word_start > 0
            && (bytes[word_start - 1].is_ascii_alphanumeric() || bytes[word_start - 1] == b'-')
        {
            word_start -= 1;
        }
        let raw_from_word = &self.input[word_start..];
        let is_src = raw_from_word.starts_with("src_") && self.looks_like_inline_src(raw_from_word);
        let is_call =
            raw_from_word.starts_with("call_") && self.looks_like_inline_call(raw_from_word);
        if !is_src && !is_call {
            return None;
        }
        if !self
            .builder
            .last_text_ends_with(&self.input[word_start..token.start], token.start)
        {
            return None;
        }

        // Build a synthetic token at word_start
        let synth = crate::tokenizer::token::Token::new(
            crate::tokenizer::token::TokenKind::Text,
            word_start,
            token.start, // end of the text portion (before `_`)
            self.input[word_start..token.start].to_string(),
        );
        let object = if is_src {
            inline_objects::try_inline_src(&mut self.builder, &synth)
        } else {
            inline_objects::try_inline_babel_call(&mut self.builder, &synth)
        };
        let id = object?;
        // Only now remove the `src` / `call` prefix already merged into a text
        // node; an incomplete object keeps it as text.
        self.builder.truncate_last_text_by(token.start - word_start);
        let end = self.builder.arena.get(id).end;
        self.consume_tokens_until(token, end);
        Some(id)
    }

    fn looks_like_inline_src(&self, raw: &str) -> bool {
        // src_LANG{ or src_LANG[
        let after = &raw[4..]; // after "src_"
        let lang_end = after
            .find(|c: char| !c.is_ascii_alphanumeric() && c != '-' && c != '_')
            .unwrap_or(after.len());
        if lang_end == 0 {
            return false;
        }
        let rest = &after[lang_end..];
        rest.starts_with('{') || rest.starts_with('[')
    }

    fn looks_like_inline_call(&self, raw: &str) -> bool {
        // call_NAME( or call_NAME[
        let after = &raw[5..]; // after "call_"
        let name_end = after
            .find(|c: char| !c.is_ascii_alphanumeric() && c != '-' && c != '_')
            .unwrap_or(after.len());
        if name_end == 0 {
            return false;
        }
        let rest = &after[name_end..];
        rest.starts_with('(') || rest.starts_with('[')
    }

    /// `^` or `_` — try sub/superscript, fall back to text.
    fn try_sub_superscript(&mut self, token: &Token, kind: NodeType) -> Option<NodeId> {
        if !self.is_valid_sub_superscript_pre(token) {
            return self.handle_text(token);
        }
        self.try_sub_superscript_object(token, kind)
            .or_else(|| self.handle_text(token))
    }

    /// Build a sub/superscript object and consume its tokens; no side effects
    /// when the syntax does not match.
    fn try_sub_superscript_object(&mut self, token: &Token, kind: NodeType) -> Option<NodeId> {
        let id = inline_objects::try_sub_superscript(&mut self.builder, token, kind)?;
        let end = self.builder.arena.get(id).end;
        self.consume_tokens_until(token, end);
        Some(id)
    }

    /// Pre-condition for sub/superscript: previous byte in input must not be whitespace.
    fn is_valid_sub_superscript_pre(&self, token: &Token) -> bool {
        if token.start == 0 {
            return false;
        }
        let prev_byte = self.input.as_bytes()[token.start - 1];
        !matches!(prev_byte, b' ' | b'\t' | b'\n' | b'\r')
    }

    fn handle_backslash_inline(&mut self, token: &Token) -> Option<NodeId> {
        if let Some(id) = self.try_latex_fragment_at(token) {
            return Some(id);
        }
        // spec §5.9: `\\` followed by optional whitespace then newline = lineBreak
        if self.peek_kind() == Some(TokenKind::Backslash) {
            let next_idx = self.cursor;
            let after_second = self.tokens.get(next_idx + 1).map(|t| t.kind);
            let is_line_break = matches!(after_second, Some(TokenKind::NewLine))
                || (matches!(after_second, Some(TokenKind::Whitespace))
                    && self.tokens.get(next_idx + 2).map(|t| t.kind) == Some(TokenKind::NewLine));
            if is_line_break {
                self.cursor += 1; // consume the second backslash
                let end = self.tokens[next_idx].end;
                use crate::types::node_type::NodeType;
                let mut n = crate::types::node::OrgNode::new(NodeType::LineBreak, token.start, end);
                n.value = Some("\\\\".to_string());
                return Some(self.builder.arena.alloc(n));
            }
        }
        self.handle_backslash_entity_or_unresolved(token)
    }

    /// Shared entity detection for `\word` at any position.
    /// Fix 2: uses `longest_entity_prefix` to split text tokens at boundary.
    fn handle_backslash_entity_or_unresolved(&mut self, token: &Token) -> Option<NodeId> {
        if let Some(next) = self.tokens.get(self.cursor)
            && next.kind == TokenKind::Text
        {
            let full = next.text.clone();
            let word = entity::longest_entity_prefix(&full);
            if !word.is_empty() {
                let word = word.to_string();
                if let Some(id) =
                    entity::try_handle(&mut self.builder, &self.ctx, token.start, &word)
                {
                    self.cursor += 1; // consume the full text token
                    let suffix = full[word.len()..].to_string();

                    // Consume optional `{}` terminator (org entity syntax)
                    let has_brace_term = suffix.is_empty()
                        && self.peek_kind() == Some(TokenKind::OpenBrace)
                        && self
                            .tokens
                            .get(self.cursor + 1)
                            .map(|t| t.kind == TokenKind::CloseBrace)
                            .unwrap_or(false);
                    if has_brace_term {
                        self.cursor += 2; // consume { and }
                        let n = self.builder.arena.get_mut(id);
                        if let Some(ref mut v) = n.value {
                            v.push_str("{}");
                        }
                        n.end += 2;
                    }

                    self.builder.save_last_node(id);
                    if !suffix.is_empty() {
                        let suffix_start = token.start + 1 + word.len();
                        let suf_id = self.builder.upsert_text_or_create(&suffix, suffix_start);
                        self.builder.attach_to_tree(&self.ctx, suf_id);
                        self.builder.save_last_node(suf_id);
                    }
                    return None;
                }
            }
        }
        Some(self.builder.create_unresolved(&token.text, token.start))
    }

    // ── Drawer / property helpers ─────────────────────────────────────────────

    // ── Table helpers ──────────────────────────────────────────────────────────

    /// True at the end of the line. Trailing spaces after the closing `|` form
    /// their own cell, as in TS, so they stay in the tree.
    fn next_is_eol(&self) -> bool {
        self.peek_kind()
            .is_none_or(|kind| kind == TokenKind::NewLine)
    }

    /// Collect text of all tokens from cursor to (not including) the next NewLine.
    fn peek_until_newline(&self) -> String {
        let mut buf = String::new();
        let mut i = self.cursor;
        while i < self.tokens.len() {
            if self.tokens[i].kind == TokenKind::NewLine {
                break;
            }
            buf.push_str(&self.tokens[i].text);
            i += 1;
        }
        buf
    }

    /// Advance cursor past all tokens up to (not including) the next NewLine.
    /// Returns the `end` position of the last consumed token.
    fn skip_until_newline(&mut self) -> usize {
        let mut last_end = self
            .tokens
            .get(self.cursor.saturating_sub(1))
            .map(|t| t.end)
            .unwrap_or(0);
        while self.cursor < self.tokens.len() {
            if self.tokens[self.cursor].kind == TokenKind::NewLine {
                break;
            }
            last_end = self.tokens[self.cursor].end;
            self.cursor += 1;
        }
        last_end
    }

    /// Look ahead for a `NAME:` after the current colon; the name may span
    /// several tokens (`CUSTOM_ID`, `header-args`).
    /// Returns (name, tokens_to_skip) if found.
    fn lookahead_property_name(&self) -> Option<(String, usize)> {
        let is_name_part = |token: &&Token| {
            matches!(token.kind, TokenKind::Underscore | TokenKind::Dash)
                || (token.kind == TokenKind::Text
                    && token.text.chars().all(|c| c.is_ascii_alphanumeric()))
        };
        let name_parts = self.tokens[self.cursor..]
            .iter()
            .take_while(is_name_part)
            .collect::<Vec<_>>();
        let closes = self
            .tokens
            .get(self.cursor + name_parts.len())
            .is_some_and(|token| token.kind == TokenKind::Colon);
        if name_parts.is_empty() || !closes {
            return None;
        }
        let name = name_parts.iter().map(|token| token.text.as_str()).collect();
        Some((name, name_parts.len() + 1))
    }

    /// A `:NAME:` at line start or after an indent, as in the TS parser.
    fn starts_property_line(&self) -> bool {
        (self.ctx.at_line_start || self.ctx.list.pending_nonlist_indent)
            && !self.ctx.inside_keyword
            && self.lookahead_property_name().is_some()
    }

    /// Turn a `:NAME: value` line into a `property` node and attach it.
    fn handle_property_line(&mut self, token: &Token) -> Option<NodeId> {
        let (name, skip) = self.lookahead_property_name()?;
        self.cursor += skip;
        let rest = self.peek_until_newline();
        self.skip_until_newline();
        let separator = property::separator_len(&rest);
        let marker = format!(":{name}:{}", &rest[..separator]);
        let line = property::PropertyLine {
            name: &name,
            start: token.start,
            marker: &marker,
            value: &rest[separator..],
        };
        let property_id = property::create(&mut self.builder, &line);
        self.attach_created_node(Some(property_id));
        drawer::on_property_line(&mut self.builder, &mut self.ctx, &name, property_id);
        None
    }

    fn annotate_link_types_step(&mut self) -> bool {
        let from = self.next_link_scan;
        let to = (from + LINK_NODES_PER_STEP).min(self.builder.arena.len());
        link::annotate_link_types_in(&mut self.builder.arena, &self.config, from..to);
        self.next_link_scan = to;
        to == self.builder.arena.len()
    }

    /// Split a keyword line into two text children, as in TS: the key with
    /// its colon and one following space (`"#+TITLE: "`), then the value.
    fn route_keyword_token(&mut self, kw_id: NodeId, token: &Token) -> NodeId {
        let key_id = self.builder.arena.get(kw_id).children.first().copied();
        let Some(key_id) = key_id else {
            return self.builder.upsert_text_or_create(&token.text, token.start);
        };
        let has_value = self.builder.arena.get(kw_id).children.len() >= 2;
        if !self.ctx.keyword_past_colon {
            self.append_keyword_text(key_id, &token.text);
            // A colon ends the key unless the key already has a space (block
            // headers such as `#+begin_src python :results`).
            let key_has_space = self
                .builder
                .arena
                .get(key_id)
                .value
                .as_deref()
                .is_some_and(|key| key.contains(' '));
            self.ctx.keyword_past_colon = token.kind == TokenKind::Colon && !key_has_space;
            return key_id;
        }
        if has_value {
            let value_id = self.builder.arena.get(kw_id).children[1];
            self.append_keyword_text(value_id, &token.text);
            return value_id;
        }
        let separator = token
            .text
            .chars()
            .next()
            .filter(|c| c.is_whitespace())
            .map_or(0, char::len_utf8);
        let separator = if token.kind == TokenKind::Whitespace {
            separator
        } else {
            0
        };
        self.append_keyword_text(key_id, &token.text[..separator]);
        if separator == token.text.len() {
            return key_id;
        }
        let value_id = self
            .builder
            .create_text(&token.text[separator..], token.start + separator);
        self.builder.arena.append_child(kw_id, value_id);
        value_id
    }

    fn append_keyword_text(&mut self, text_id: NodeId, value: &str) {
        let text = self.builder.arena.get_mut(text_id);
        text.value.get_or_insert_default().push_str(value);
        text.end += value.len();
    }

    /// Run finalization passes in-place (for the incremental OrgParser path).
    pub fn finalize_in_place(&mut self) {
        while !self.finalize_step() {}
    }

    pub fn finalization_started(&self) -> bool {
        self.pass_started
    }

    pub fn finalize_step(&mut self) -> bool {
        if let Some(pass) = FINALIZATION_PASSES.get(self.next_pass) {
            self.pass_started = true;
            if pass(self) {
                self.next_pass += 1;
            }
        }
        self.next_pass >= FINALIZATION_PASSES.len()
    }

    /// The tree before finalization: for a nested body, whose passes run with
    /// the enclosing document.
    pub(crate) fn into_raw_arena(mut self) -> Arena {
        while !self.advance(usize::MAX) {}
        self.builder.arena
    }

    fn parse_block_body(&mut self, block_id: NodeId, body_id: NodeId) {
        self.body_job =
            block_content::start_body(&self.builder.arena, block_id, body_id, &self.config);
    }

    pub fn into_arena(mut self) -> Arena {
        self.finalize_in_place();
        self.builder.arena
    }

    pub fn current_pos(&self) -> usize {
        self.parsed_byte_pos
    }

    pub fn current_utf16_pos(&self) -> usize {
        self.positions.byte_to_utf16(self.parsed_byte_pos)
    }

    pub fn to_json(&self) -> serde_json::Value {
        crate::tools::json::serialize_with_positions(&self.builder.arena, &self.positions)
    }

    pub fn positions(&self) -> &PositionMap {
        &self.positions
    }

    pub fn node_count(&self) -> usize {
        self.builder.arena.len()
    }

    pub fn is_complete(&self) -> bool {
        self.complete && self.body_job.is_none()
    }

    pub fn set_stop_at(&mut self, pos: usize) {
        let byte = PositionMap::byte_offset_for_utf16(&self.input, pos);
        let line_end = self.safe_line_end(byte);
        if line_end >= self.input.len() {
            return;
        }
        let stop = self.input[..line_end].encode_utf16().count();
        if self.ctx.stop_at.is_some_and(|current| current <= stop) {
            return;
        }
        self.ctx.stop_at = Some(stop);
        self.builder.set_scan_limit(Some(line_end));
    }

    pub fn stopped_at(&self) -> Option<usize> {
        self.ctx.stop_at.filter(|_| !self.is_complete())
    }

    pub fn clear_stop_at(&mut self) {
        self.ctx.stop_at = None;
        self.builder.set_scan_limit(None);
    }

    fn safe_line_end(&self, byte: usize) -> usize {
        if byte == 0 || self.input.as_bytes().get(byte - 1) == Some(&b'\n') {
            return byte;
        }
        self.input[byte..]
            .find('\n')
            .map_or(self.input.len(), |offset| byte + offset + 1)
    }
}

fn finalize_positions(arena: &mut Arena) {
    for index in (0..arena.len()).rev() {
        let node_id = NodeId(index);
        let children_end = {
            let node = arena.get(node_id);
            node.children
                .iter()
                .chain(node.title.iter())
                .chain(node.section.iter())
                .map(|child_id| arena.get(*child_id).end)
                .max()
        };

        if let Some(max_end) = children_end {
            let node = arena.get_mut(node_id);
            if max_end > node.end {
                node.end = max_end;
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::Parser;

    #[test]
    fn parser_tokenizes_only_the_current_line() {
        let suffix = "second line\n".repeat(1_000);
        let input = format!("first line\n{suffix}");
        let mut parser = Parser::new(&input);

        assert_eq!(parser.tokenized_until, 0);
        parser.advance(1);

        assert_eq!(parser.tokenized_until, "first line\n".len());
        assert!(parser.tokenized_until < input.len());
    }

    #[test]
    fn parser_discards_tokens_from_completed_lines() {
        let input = "word word word\n".repeat(1_000);
        let mut parser = Parser::new(&input);

        while !parser.advance(256) {}

        assert!(parser.tokens.len() < 16);
    }

    #[test]
    fn stop_boundary_prevents_multiline_lookahead() {
        let middle = "x = 1\n".repeat(1_000);
        let input = format!("\\begin{{align}}\n{middle}\\end{{align}}\n");
        let mut parser = Parser::new(&input);
        parser.set_stop_at("\\begin{align}\n".encode_utf16().count());

        while !parser.advance(256) {}

        assert!(parser.tokenized_until < input.len());
        assert!(!parser.builder.arena.to_sexp().contains("latexEnvironment"));
    }
}
