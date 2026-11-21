use crate::tokenizer::token::TokenKind;
use crate::types::{arena::Arena, node::NodeId, node_type::NodeType};

// ── Sub-context structs ───────────────────────────────────────────────────────

/// State for block parsing (#+BEGIN_* … #+END_*).
#[derive(Debug, Clone, Default)]
pub struct BlockCtx {
    pub current_body: Option<NodeId>,
    pub block_begin: Option<NodeId>,
    /// Lowercase block-type name from #+BEGIN_NAME (e.g. "src", "quote").
    /// Used to validate that #+END_NAME matches the open block.
    pub block_begin_name: Option<String>,
    /// True when inside block body and current line had ONLY whitespace so far.
    /// Lets " #+end_src" (indented) close the block like "#+end_src" does.
    pub line_only_whitespace: bool,
    pub src_block_begin: Option<NodeId>,
    /// Byte offset of the first body line of the open block.
    pub body_line_start: usize,
    /// Block names (lowercase) known to have no `#+end_` before the given
    /// byte offset: such `#+begin_` lines stay keywords, so an unclosed block
    /// is reparsed once instead of reopening on every nested begin.
    pub unclosable: Vec<(String, usize)>,
}

impl BlockCtx {
    pub fn reset(&mut self) {
        self.block_begin = None;
        self.block_begin_name = None;
    }
}

/// State for table parsing.
#[derive(Debug, Clone, Default)]
pub struct TableCtx {
    pub inside: bool,
    pub current_table: Option<NodeId>,
    pub current_row: Option<NodeId>,
    pub current_cell: Option<NodeId>,
    pub inside_cell: bool,
}

/// State for drawer and property-block parsing.
#[derive(Debug, Clone, Default)]
pub struct DrawerCtx {
    /// `:PROPERTIES:` line waiting for its `:END:`.
    pub open_properties: Option<NodeId>,
}

/// State for inline markup (bold, italic, verbatim, …).
#[derive(Debug, Clone, Default)]
pub struct MarkupCtx {
    pub stack: Vec<(NodeId, NodeType)>,
    /// True while inside ~ (InlineCode) or = (Verbatim).
    pub inside_raw: bool,
    pub raw_node: Option<NodeId>,
}

/// State for list parsing.
#[derive(Debug, Clone, Default)]
pub struct ListCtx {
    pub nested_lists: Vec<NodeId>,
    pub inside_list_item: bool,
    pub next_indent_node: Option<NodeId>,
    pub pending_nonlist_indent: bool,
}

impl ListCtx {
    pub fn last_list(&self) -> Option<NodeId> {
        self.nested_lists.last().copied()
    }
    pub fn top_level_list(&self) -> Option<NodeId> {
        self.nested_lists.first().copied()
    }
    pub fn exit_list(&mut self) {
        self.nested_lists.clear();
        self.inside_list_item = false;
    }
    pub fn exit_last_list(&mut self) {
        self.nested_lists.pop();
    }
}

// ── Main ParseContext ─────────────────────────────────────────────────────────

#[derive(Debug, Clone)]
pub struct ParseContext {
    // Sub-contexts
    pub block: BlockCtx,
    pub table: TableCtx,
    pub drawer: DrawerCtx,
    pub markup: MarkupCtx,
    pub list: ListCtx,

    // Headline
    pub inside_headline: bool,
    pub pending_stars: Option<(usize, usize)>,
    pub last_section: Option<NodeId>,

    // Keyword accumulation
    pub inside_keyword: bool,
    pub last_keyword: Option<NodeId>,
    pub keyword_past_colon: bool,

    // Planning and clock lines
    pub current_planning: Option<NodeId>,
    pub current_clock: Option<NodeId>,
    pub last_closed_date: Option<NodeId>,

    // Footnote definition body
    pub current_footnote_def: Option<NodeId>,

    // Comment / fixed-width
    pub inside_comment: bool,
    pub current_comment: Option<NodeId>,
    pub inside_fixed_width: bool,
    pub current_fixed_width: Option<NodeId>,

    // LaTeX environments
    pub begin_latex_env_keyword: Option<NodeId>,
    pub end_latex_env_keyword: Option<NodeId>,
    pub begin_latex_bracket: Option<NodeId>,

    // Token-level navigation
    pub at_line_start: bool,
    pub last_value_was_newline: bool,
    pub current_token_text: Option<String>,
    pub prev_token_text: Option<String>,
    pub next_token_kind: Option<TokenKind>,

    // Incremental / partial parse
    pub stop_at: Option<usize>,

    // Dead-code placeholders kept for future incremental-parse refactor
    #[allow(dead_code)]
    pub brackets_stack: Vec<BracketEntry>,
}

#[derive(Debug, Clone)]
pub struct BracketEntry {
    pub node_id: NodeId,
    pub kind: BracketKind,
    pub start: usize,
}

#[derive(Debug, Clone, PartialEq)]
pub enum BracketKind {
    Link,
    LinkName,
    AngleDate,
    SquareDate,
}

impl Default for ParseContext {
    fn default() -> Self {
        Self {
            block: BlockCtx::default(),
            table: TableCtx::default(),
            drawer: DrawerCtx::default(),
            markup: MarkupCtx::default(),
            list: ListCtx::default(),

            inside_headline: false,
            pending_stars: None,
            last_section: None,

            inside_keyword: false,
            last_keyword: None,
            keyword_past_colon: false,

            current_planning: None,
            current_clock: None,
            last_closed_date: None,
            current_footnote_def: None,

            inside_comment: false,
            current_comment: None,
            inside_fixed_width: false,
            current_fixed_width: None,

            begin_latex_env_keyword: None,
            end_latex_env_keyword: None,
            begin_latex_bracket: None,

            at_line_start: true,
            last_value_was_newline: false,
            current_token_text: None,
            prev_token_text: None,
            next_token_kind: None,

            stop_at: None,
            brackets_stack: Vec::new(),
        }
    }
}

impl ParseContext {
    pub fn new() -> Self {
        Self::default()
    }

    // ── List delegation ───────────────────────────────────────────────────

    pub fn last_list(&self) -> Option<NodeId> {
        self.list.last_list()
    }
    pub fn top_level_list(&self) -> Option<NodeId> {
        self.list.top_level_list()
    }
    pub fn list_level(&self, arena: &Arena) -> usize {
        self.list
            .next_indent_node
            .and_then(|id| arena.get(id).value.as_deref().map(|v| v.len() / 2))
            .unwrap_or(0)
    }
    pub fn setup_new_parent_list_by_level(&mut self, arena: &Arena) -> Option<NodeId> {
        let level = self.list_level(arena);
        self.list
            .nested_lists
            .retain(|list_id| arena.get(*list_id).level.unwrap_or(0) <= level);
        self.list.last_list()
    }
    pub fn last_list_item(&self, arena: &Arena) -> Option<NodeId> {
        self.list
            .nested_lists
            .last()
            .and_then(|list_id| arena.get(*list_id).children.last().copied())
    }
    pub fn is_list_operator(text: &str) -> bool {
        let re_unordered = text == "- " || text == "+ ";
        let re_ordered = text.len() >= 3 && {
            let bytes = text.as_bytes();
            bytes[0].is_ascii_digit() && (text.ends_with(") ") || text.ends_with(". "))
        };
        re_unordered || re_ordered
    }
    pub fn add_nested_list(&mut self, list_id: NodeId) {
        self.list.nested_lists.push(list_id);
    }
    pub fn exit_list(&mut self) {
        self.list.exit_list();
    }
    pub fn exit_last_list(&mut self) {
        self.list.exit_last_list();
    }
    pub fn reset_indent(&mut self) {
        self.list.next_indent_node = None;
    }

    // ── Block delegation ──────────────────────────────────────────────────

    pub fn reset_src_block_info(&mut self) {
        self.block.src_block_begin = None;
    }
    pub fn reset_block_info(&mut self) {
        self.block.reset();
    }

    // ── LaTeX ─────────────────────────────────────────────────────────────

    pub fn reset_latex_environment_info(&mut self) {
        self.begin_latex_env_keyword = None;
        self.end_latex_env_keyword = None;
        self.begin_latex_bracket = None;
    }

    // ── Flat aliases for back-compat (used in handlers) ───────────────────
    // These allow gradual migration: callers can use ctx.list.nested_lists instead
    // of ctx.list.list.nested_lists until each handler is updated.

    pub fn nested_lists_ref(&self) -> &Vec<NodeId> {
        &self.list.nested_lists
    }

    pub fn markup_stack_ref(&self) -> &Vec<(NodeId, NodeType)> {
        &self.markup.stack
    }

    #[allow(dead_code)]
    pub fn exit_nested_list_in_ranges(&mut self, _start: usize, _end: usize) {}
    #[allow(dead_code)]
    pub fn exit_section_by_range(&mut self, _start: usize, _end: usize) {}
}
