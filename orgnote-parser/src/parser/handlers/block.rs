use crate::parser::{builder::AstBuilder, context::ParseContext};
use crate::tokenizer::token::Token;
use crate::types::node::NodeId;
use crate::types::{node::OrgNode, node_type::NodeType};

use super::block_header::{HeaderNodes, attach_language};

use super::keyword::collect_text;

/// Extract the block name from a #+BEGIN_NAME or #+BEGIN: keyword line.
/// Returns None for unrecognised or malformed keywords.
pub fn extract_block_name(text: &str) -> Option<String> {
    let lower = text.to_lowercase();
    let s = lower.trim_start_matches("#+").trim_start();
    if let Some(rest) = s.strip_prefix("begin_") {
        let name = rest.split_whitespace().next().unwrap_or("").to_string();
        return if name.is_empty() { None } else { Some(name) };
    }
    if s.starts_with("begin:") {
        // Dynamic block — use ":" as the sentinel name
        return Some(":".to_string());
    }
    None
}

/// Detect #+BEGIN: (dynamic block) from keyword text.
/// Returns Some(name) if this is a dynamic block, None otherwise.
pub fn dynamic_block_name(text: &str) -> Option<String> {
    let lower = text.to_lowercase();
    let s = lower.trim_start_matches("#+").trim_start();
    if !s.starts_with("begin:") {
        return None;
    }
    // The block NAME is the first word after "begin: "
    let rest = text.trim_start_matches("#+").trim_start();
    let rest = rest["begin:".len()..].trim_start();
    let name = rest.split_whitespace().next()?.to_string();
    Some(name)
}

/// Map #+begin_xxx text → NodeType
pub fn block_type_for(keyword_text: &str) -> Option<NodeType> {
    let s = keyword_text.to_lowercase();
    let s = s.trim_start_matches("#+").trim_start();
    if s.starts_with("begin_src") {
        return Some(NodeType::SrcBlock);
    }
    if s.starts_with("begin_quote") {
        return Some(NodeType::QuoteBlock);
    }
    if s.starts_with("begin_example") {
        return Some(NodeType::ExampleBlock);
    }
    if s.starts_with("begin_html") {
        return Some(NodeType::HtmlBlock);
    }
    if s.starts_with("begin_export") {
        return Some(NodeType::ExportBlock);
    }
    if s.starts_with("begin_comment") {
        return Some(NodeType::CommentBlock);
    }
    if s.starts_with("begin_verse") {
        return Some(NodeType::VerseBlock);
    }
    None
}

/// Convert the #+begin_* keyword node into a full block structure.
///
/// JS org-mode-ast structure:
///   Block
///     BlockHeader
///       keyword
///         text("#+BEGIN_SRC ")      ← prefix only
///         srcLanguage("python")     ← child of keyword, correct byte range
///     BlockBody
///       text(...)
///     BlockFooter
///       keyword
pub fn begin(builder: &mut AstBuilder, ctx: &mut ParseContext, kw_id: NodeId) {
    let text = collect_text(builder, kw_id);
    // Dynamic block: #+BEGIN: NAME PARAMS  (ends with #+END:)
    let block_type = if let Some(ref _name) = dynamic_block_name(&text) {
        NodeType::DynamicBlock
    } else {
        block_type_for(&text).unwrap_or(NodeType::CustomBlock)
    };
    // Record the block name (lowercase) so end() can validate it matches #+END_NAME.
    ctx.block.block_begin_name = extract_block_name(&text);

    let kw_start = builder.arena.get(kw_id).start;

    // The keyword text child holds the FULL accumulated text (e.g. "#+BEGIN_SRC python").
    // Its end is the true end of the keyword span — NOT kw_id.end which was set to
    // plus.end (position after "+") when the keyword was first created.
    let kw_text_end = builder
        .arena
        .get(kw_id)
        .children
        .last()
        .map(|&cid| builder.arena.get(cid).end)
        .unwrap_or_else(|| builder.arena.get(kw_id).end);

    // Remove keyword from its current parent's children list
    let old_parent = builder.arena.get(kw_id).parent;
    let leading_indent = old_parent.and_then(|pid| builder.take_preceding_indent(pid, kw_id));
    let block_start = leading_indent.map_or(kw_start, |id| builder.arena.get(id).start);
    if let Some(old_pid) = old_parent {
        builder
            .arena
            .get_mut(old_pid)
            .children
            .retain(|&id| id != kw_id);
    }

    // Create Block container
    let block_id = builder
        .arena
        .alloc(OrgNode::new(block_type, block_start, block_start));

    // Attach block to old parent
    if let Some(old_pid) = old_parent {
        builder.arena.append_child(old_pid, block_id);
    } else {
        let root = builder.arena.root_id();
        builder.arena.append_child(root, block_id);
    }

    // Create BlockHeader with the correct span.
    let header_id = builder.arena.alloc(OrgNode::new(
        NodeType::BlockHeader,
        block_start,
        kw_text_end,
    ));
    builder.arena.append_child(block_id, header_id);
    if let Some(indent_id) = leading_indent {
        builder.arena.append_child(header_id, indent_id);
    }
    builder.arena.append_child(header_id, kw_id);
    builder.arena.get_mut(kw_id).parent = Some(header_id);
    // Update keyword node's end to the true text end.
    builder.arena.get_mut(kw_id).end = kw_text_end;

    let needs_lang = matches!(
        block_type,
        NodeType::SrcBlock | NodeType::ExportBlock | NodeType::HtmlBlock
    );
    if needs_lang {
        let nodes = HeaderNodes {
            block_id,
            header_id,
            kw_id,
        };
        attach_language(builder, &nodes, &text);
    }

    // Create BlockBody (start will be set on the first routed token).
    let body_id = builder
        .arena
        .alloc(OrgNode::new(NodeType::BlockBody, kw_text_end, kw_text_end));
    builder.arena.append_child(block_id, body_id);

    ctx.block.block_begin = Some(block_id);
    ctx.block.current_body = Some(body_id);
    // The body starts after the header's newline (or at the end of input).
    let input_len = builder.input_len();
    ctx.block.body_line_start = builder
        .input_slice(kw_text_end, input_len)
        .find('\n')
        .map_or(input_len, |newline| kw_text_end + newline + 1);
    ctx.last_keyword = None;
    ctx.inside_keyword = false; // safety: prevent stale keyword mode after block close
}

/// Route a token into BlockBody as raw text (no markup parsing)
pub fn route_to_body(
    builder: &mut AstBuilder,
    ctx: &ParseContext,
    token: &Token,
) -> Option<NodeId> {
    let body_id = ctx.block.current_body?;

    // On the first token routed to this body, set the body's start position
    // to the actual start of content (not the #+...\n keyword end position).
    {
        let body = builder.arena.get_mut(body_id);
        if body.children.is_empty() {
            body.start = token.start;
        }
    }

    // Merge adjacent text in body
    let last_child = builder.arena.get(body_id).children.last().copied();
    if let Some(last_id) = last_child {
        let last = builder.arena.get_mut(last_id);
        if last.node_type == NodeType::Text {
            let added = token.text.len();
            last.value.get_or_insert_default().push_str(&token.text);
            last.end += added;
            builder.arena.get_mut(body_id).end += added;
            return Some(last_id);
        }
    }

    let mut n = OrgNode::new(NodeType::Text, token.start, token.end);
    n.value = Some(token.text.clone());
    let text_id = builder.arena.alloc(n);
    builder.arena.append_child(body_id, text_id);
    builder.arena.get_mut(body_id).end = token.end;
    Some(text_id)
}

/// Close the block with a #+end_* keyword node
/// Force-close an unclosed block when a higher-priority element (e.g. a headline)
/// is encountered.  The block ends at `pos` with no footer node.
/// A block without its `#+end_` is not a block (Org, TS): replace it by its
/// keyword line (and the newline after it) and drop the raw body, which the
/// parser then reads again as ordinary content. Returns the node to continue
/// after, or `None` when no block is open.
pub fn collapse_unclosed(builder: &mut AstBuilder, ctx: &mut ParseContext) -> Option<NodeId> {
    let block_id = ctx.block.block_begin?;
    let lines = builder
        .arena
        .get(block_id)
        .children
        .clone()
        .into_iter()
        .flat_map(|child| match builder.arena.get(child).node_type {
            NodeType::BlockHeader => unwound_header(builder, child),
            NodeType::BlockBody => Vec::new(),
            _ => vec![child],
        })
        .collect::<Vec<_>>();
    let parent_id = builder.arena.get(block_id).parent?;
    lines
        .iter()
        .for_each(|&id| builder.arena.get_mut(id).parent = Some(parent_id));
    let last = lines.last().copied();
    let children = &mut builder.arena.get_mut(parent_id).children;
    if let Some(index) = children.iter().position(|&id| id == block_id) {
        children.splice(index..=index, lines);
    }
    ctx.block.block_begin = None;
    ctx.block.block_begin_name = None;
    ctx.block.current_body = None;
    ctx.last_keyword = None;
    ctx.inside_keyword = false;
    last
}

/// Header → [indent], keyword whose text children are the raw line.
fn unwound_header(builder: &mut AstBuilder, header_id: NodeId) -> Vec<NodeId> {
    let children = builder.arena.get(header_id).children.clone();
    let indent = children
        .iter()
        .copied()
        .filter(|&id| builder.arena.get(id).is(NodeType::Indent))
        .collect::<Vec<_>>();
    let line_parts = children
        .iter()
        .copied()
        .filter(|&id| !builder.arena.get(id).is(NodeType::Indent))
        .collect::<Vec<_>>();
    let Some(&kw_id) = line_parts.first() else {
        return children;
    };
    let line = line_parts
        .iter()
        .map(|&id| builder.arena.raw_value(id))
        .collect::<String>();
    set_keyword_line(builder, kw_id, &line);
    indent.into_iter().chain(std::iter::once(kw_id)).collect()
}

/// A `#+begin_` line that opens no block, as TS shapes it: key text with its
/// first space, then the rest of the line.
pub fn set_keyword_line(builder: &mut AstBuilder, kw_id: NodeId, line: &str) {
    let start = builder.arena.get(kw_id).start;
    let key_len = line.find(' ').map_or(line.len(), |space| space + 1);
    let mut texts = vec![builder.create_text(&line[..key_len], start)];
    if key_len < line.len() {
        texts.push(builder.create_text(&line[key_len..], start + key_len));
    }
    texts
        .iter()
        .for_each(|&id| builder.arena.get_mut(id).parent = Some(kw_id));
    let keyword = builder.arena.get_mut(kw_id);
    keyword.children = texts;
    keyword.properties = None;
    keyword.end = start + line.len();
}

pub fn end(builder: &mut AstBuilder, ctx: &mut ParseContext, footer_kw_id: NodeId) {
    let block_id = match ctx.block.block_begin {
        Some(id) => id,
        None => return,
    };

    let footer_start = builder.arena.get(footer_kw_id).start;
    let footer_end = builder.arena.get(footer_kw_id).end;

    // Remove footer keyword from its current parent
    let old_parent = builder.arena.get(footer_kw_id).parent;
    if let Some(old_pid) = old_parent {
        builder
            .arena
            .get_mut(old_pid)
            .children
            .retain(|&id| id != footer_kw_id);
    }

    // As in TS: an indented footer takes its indent from the body; then, and
    // for an indented header, the newline before the footer stays in the
    // body. Otherwise that newline moves out between body and footer.
    let footer_indent = ctx
        .block
        .current_body
        .and_then(|body_id| split_footer_indent(builder, body_id));
    let indented = footer_indent.is_some() || has_header_indent(builder, block_id);
    // Strip trailing '\n' from the body's last text node and emit it as a
    // separate newLine child of the block (between BlockBody and BlockFooter),
    // matching JS org-mode-ast structure.
    if let Some(body_id) = ctx.block.current_body.filter(|_| !indented) {
        let last_text_id = builder.arena.get(body_id).children.last().copied();
        if let Some(txt_id) = last_text_id {
            let nl_pos = {
                let txt = builder.arena.get_mut(txt_id);
                if txt.node_type == NodeType::Text {
                    let ends_nl = txt.value.as_deref().is_some_and(|v| v.ends_with('\n'));
                    if ends_nl {
                        if let Some(v) = txt.value.as_mut() {
                            v.pop();
                        }
                        txt.end -= 1;
                        let p = txt.end;
                        builder.arena.get_mut(body_id).end = p;
                        Some(p)
                    } else {
                        None
                    }
                } else {
                    None
                }
            };
            if let Some(pos) = nl_pos {
                let nl_node =
                    OrgNode::new_with_value(NodeType::NewLine, pos, pos + 1, "\n".to_string());
                let nl_id = builder.arena.alloc(nl_node);
                builder.arena.append_child(block_id, nl_id);
            }
        }
    }

    // Create BlockFooter
    let footer_begin = footer_indent.map_or(footer_start, |id| builder.arena.get(id).start);
    let footer_id = builder.arena.alloc(OrgNode::new(
        NodeType::BlockFooter,
        footer_begin,
        footer_end,
    ));
    builder.arena.append_child(block_id, footer_id);
    if let Some(indent_id) = footer_indent {
        builder.arena.append_child(footer_id, indent_id);
    }
    builder.arena.append_child(footer_id, footer_kw_id);
    builder.arena.get_mut(footer_kw_id).parent = Some(footer_id);

    builder.arena.get_mut(block_id).end = footer_end;
    // An empty block has no body node, as in TS.
    if let Some(body_id) = ctx.block.current_body
        && builder.arena.get(body_id).children.is_empty()
    {
        builder
            .arena
            .get_mut(block_id)
            .children
            .retain(|&id| id != body_id);
    }

    ctx.block.block_begin = None;
    ctx.block.block_begin_name = None;
    ctx.block.current_body = None;
    ctx.last_keyword = None;
    ctx.inside_keyword = false; // prevent stale keyword mode after block close

    // Reset last_node to BlockFooter so subsequent text tokens don't merge
    // into the keyword's text child across the block boundary.
    builder.save_last_node(footer_id);
}

fn has_header_indent(builder: &AstBuilder, block_id: NodeId) -> bool {
    let header_id = builder.arena.get(block_id).children.first().copied();
    header_id
        .and_then(|id| builder.arena.get(id).children.first().copied())
        .is_some_and(|id| builder.arena.get(id).is(NodeType::Indent))
}

/// Split the whitespace after the body's last newline into an indent node.
fn split_footer_indent(builder: &mut AstBuilder, body_id: NodeId) -> Option<NodeId> {
    let text_id = *builder.arena.get(body_id).children.last()?;
    let text = builder.arena.get(text_id);
    let value = text.value.as_deref().filter(|_| text.is(NodeType::Text))?;
    let line_start = value.rfind('\n')? + 1;
    let indent = &value[line_start..];
    if indent.is_empty() || !indent.chars().all(|c| matches!(c, ' ' | '\t')) {
        return None;
    }
    let indent = indent.to_string();
    let indent_start = text.end - indent.len();
    let text = builder.arena.get_mut(text_id);
    text.value.as_mut()?.truncate(line_start);
    text.end = indent_start;
    builder.arena.get_mut(body_id).end = indent_start;
    Some(builder.create_indent_node(&indent, indent_start))
}
