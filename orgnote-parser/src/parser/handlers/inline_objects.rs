/// Handlers for inline objects not covered by existing modules:
/// export snippets, targets, radio targets, macros, footnote references,
/// subscripts, and superscripts.
use crate::parser::builder::AstBuilder;
use crate::tokenizer::token::Token;
use crate::types::{node::NodeId, node::OrgNode, node_type::NodeType};

// ── Export snippets  @@BACKEND:CONTENT@@ ─────────────────────────────────

/// Try to parse an export snippet starting at `token` (which must be `@`).
/// Pattern: `@@BACKEND:CONTENT@@` where BACKEND=[a-zA-Z][a-zA-Z0-9_-]*
pub fn try_export_snippet(builder: &mut AstBuilder, token: &Token) -> Option<NodeId> {
    let start = token.start;
    // May span lines (Org Syntax); the parser buffers the lines it covers.
    let raw: String = builder.input_slice(start, builder.input_len()).to_string();
    if !raw.starts_with("@@") {
        return None;
    }
    let inner_start = 2;
    let close = raw[inner_start..].find("@@").map(|i| inner_start + i)?;
    let inner: String = raw[inner_start..close].to_string(); // close is already absolute offset in raw
    let colon = inner.find(':')?;
    let backend: String = inner[..colon].to_string();
    if backend.is_empty()
        || !backend
            .chars()
            .next()
            .map(|c| c.is_ascii_alphabetic())
            .unwrap_or(false)
        || !backend
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-')
    {
        return None;
    }
    let end = start + close + 2; // close already includes inner_start offset
    let content: String = inner[colon + 1..].to_string();
    let content_end = start + 2 + colon + 1 + content.len();

    let snippet_id = builder
        .arena
        .alloc(OrgNode::new(NodeType::ExportSnippet, start, end));
    // Children: operator "@@" + text BACKEND + operator ":" + text CONTENT + operator "@@"
    let op1 = make_op(builder, start, start + 2, "@@");
    builder.arena.append_child(snippet_id, op1);
    if !backend.is_empty() {
        let t = make_text(builder, start + 2, start + 2 + backend.len(), &backend);
        builder.arena.append_child(snippet_id, t);
    }
    let colon_pos = start + 2 + colon;
    let op2 = make_op(builder, colon_pos, colon_pos + 1, ":");
    builder.arena.append_child(snippet_id, op2);
    let content_start = colon_pos + 1;
    if !content.is_empty() {
        let t = make_text(builder, content_start, content_end, &content);
        builder.arena.append_child(snippet_id, t);
    }
    let op3 = make_op(builder, content_end, content_end + 2, "@@");
    builder.arena.append_child(snippet_id, op3);

    Some(snippet_id)
}

// ── Targets  <<TEXT>>  and  <<<TEXT>>> ───────────────────────────────────

/// Try to parse a target or radio-target starting at `<` (AngleOpen).
/// `<<<TEXT>>>` → RadioTarget; `<<TEXT>>` → Target.
pub fn try_target(builder: &mut AstBuilder, token: &Token) -> Option<NodeId> {
    let start = token.start;
    let raw: String = builder.line_from(start).to_string();

    if let Some(after_open) = raw.strip_prefix("<<<") {
        let close = after_open.find(">>>").map(|i| i + 3)?;
        let content = &raw[3..close];
        if content.contains('\n') || content.is_empty() {
            return None;
        }
        let end = start + close + 3;
        let id = builder
            .arena
            .alloc(OrgNode::new(NodeType::RadioTarget, start, end));
        let op1 = make_op(builder, start, start + 3, "<<<");
        builder.arena.append_child(id, op1);
        let t = make_text(builder, start + 3, start + close, content);
        builder.arena.append_child(id, t);
        let op2 = make_op(builder, start + close, end, ">>>");
        builder.arena.append_child(id, op2);
        return Some(id);
    }

    if let Some(after_open) = raw.strip_prefix("<<") {
        let close = after_open.find(">>").map(|i| i + 2)?;
        let content = &raw[2..close];
        if content.contains('\n')
            || content.contains('<')
            || content.contains('>')
            || content.is_empty()
        {
            return None;
        }
        let end = start + close + 2;
        let id = builder
            .arena
            .alloc(OrgNode::new(NodeType::Target, start, end));
        let op1 = make_op(builder, start, start + 2, "<<");
        builder.arena.append_child(id, op1);
        let t = make_text(builder, start + 2, start + close, content);
        builder.arena.append_child(id, t);
        let op2 = make_op(builder, start + close, end, ">>");
        builder.arena.append_child(id, op2);
        return Some(id);
    }

    None
}

// ── Macros  {{{NAME(ARGS)}}} ─────────────────────────────────────────────

/// Try to parse a macro starting at `{` (OpenBrace).
/// Pattern: `{{{NAME}}}` or `{{{NAME(ARGS)}}}`
pub fn try_macro(builder: &mut AstBuilder, token: &Token) -> Option<NodeId> {
    let start = token.start;
    let raw: String = builder.line_from(start).to_string();
    if !raw.starts_with("{{{") {
        return None;
    }
    let close = raw[3..].find("}}}").map(|i| i + 3)?;
    let inner = &raw[3..close]; // NAME or NAME(ARGS)
    if inner.contains('\n') || inner.is_empty() {
        return None;
    }
    // `{{{NAME(ARGS)}}}`: arguments need their closing parenthesis.
    if inner.contains('(') && !inner.ends_with(')') {
        return None;
    }
    // Validate NAME
    let name_end = inner.find('(').unwrap_or(inner.len());
    let name = &inner[..name_end];
    if name.is_empty()
        || !name
            .chars()
            .next()
            .map(|c| c.is_ascii_alphabetic())
            .unwrap_or(false)
        || !name
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
    {
        return None;
    }
    let end = start + close + 3;
    let macro_id = builder
        .arena
        .alloc(OrgNode::new(NodeType::Macro, start, end));

    let op1 = make_op(builder, start, start + 3, "{{{");
    builder.arena.append_child(macro_id, op1);

    let name_abs = start + 3;
    let tn = make_text(builder, name_abs, name_abs + name.len(), name);
    builder.arena.append_child(macro_id, tn);

    if let Some(paren_pos) = inner.find('(') {
        let args = &inner[paren_pos + 1..inner.len().saturating_sub(1)]; // strip outer parens
        let paren_abs = name_abs + paren_pos;
        let op_p1 = make_op(builder, paren_abs, paren_abs + 1, "(");
        builder.arena.append_child(macro_id, op_p1);
        if !args.is_empty() {
            let args_start = paren_abs + 1;
            let ta = make_text(builder, args_start, args_start + args.len(), args);
            builder.arena.append_child(macro_id, ta);
        }
        // paren_abs already accounts for paren_pos; closing ')' is at paren_abs + 1 + args.len()
        let close_paren = paren_abs + 1 + args.len();
        let op_p2 = make_op(builder, close_paren, close_paren + 1, ")");
        builder.arena.append_child(macro_id, op_p2);
    }

    let close_abs = start + close;
    let op2 = make_op(builder, close_abs, close_abs + 3, "}}}");
    builder.arena.append_child(macro_id, op2);

    Some(macro_id)
}

// ── Footnote references  [fn:LABEL]  [fn:: DEF]  [fn:LABEL: DEF] ────────

/// Try to parse a footnote reference starting at `[` (OpenBracket).
/// Patterns:
///   `[fn:LABEL]`            — standard reference
///   `[fn:: DEFINITION]`     — anonymous inline footnote
///   `[fn:LABEL: DEFINITION]`— labeled inline footnote
pub fn try_footnote_ref(builder: &mut AstBuilder, token: &Token) -> Option<NodeId> {
    let start = token.start;
    let raw: String = builder.line_from(start).to_string();
    if !raw.starts_with("[fn:") {
        return None;
    }
    // Find closing ']'
    // Must not span multiple lines
    let close = raw.find(']')?;
    if raw[..close].contains('\n') {
        return None;
    }
    let inner = &raw[4..close]; // everything after "[fn:" and before "]"
    let end = start + close + 1;

    let (label, definition) = if let Some(colon_pos) = inner.find(':') {
        (&inner[..colon_pos], Some(&inner[colon_pos + 1..]))
    } else {
        (inner, None)
    };

    // label must be alphanumeric + [-_] or empty (anonymous)
    let label_valid = label.is_empty()
        || label
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_');
    if !label_valid {
        return None;
    }

    let fn_id = builder
        .arena
        .alloc(OrgNode::new(NodeType::FootnoteReference, start, end));
    if !label.is_empty() {
        let props = fn_id;
        builder
            .arena
            .get_mut(props)
            .properties
            .get_or_insert_default()
            .insert("label".to_string(), label.to_string());
    }

    let op_open = make_op(builder, start, start + 1, "[");
    builder.arena.append_child(fn_id, op_open);
    let fn_prefix = make_text(builder, start + 1, start + 4, "fn:");
    builder.arena.append_child(fn_id, fn_prefix);
    if !label.is_empty() {
        let lt = make_text(builder, start + 4, start + 4 + label.len(), label);
        builder.arena.append_child(fn_id, lt);
    }
    if let Some(def) = definition {
        let colon_abs = start + 4 + label.len();
        let op_c = make_op(builder, colon_abs, colon_abs + 1, ":");
        builder.arena.append_child(fn_id, op_c);
        if !def.is_empty() {
            let def_t = make_text(builder, colon_abs + 1, end - 1, def);
            builder.arena.append_child(fn_id, def_t);
        }
    }
    let op_close = make_op(builder, end - 1, end, "]");
    builder.arena.append_child(fn_id, op_close);

    Some(fn_id)
}

// ── Sub/superscript  CHAR_{CONTENT}  CHAR^{CONTENT} ──────────────────────

/// Try to parse subscript starting at `_` or superscript starting at `^`.
/// The previous token must not be whitespace (caller is responsible for this check).
pub fn try_sub_superscript(
    builder: &mut AstBuilder,
    token: &Token,
    kind: NodeType,
) -> Option<NodeId> {
    debug_assert!(matches!(kind, NodeType::Subscript | NodeType::Superscript));
    let start = token.start;
    let raw: String = builder.line_from(start).to_string();
    let marker = if matches!(kind, NodeType::Subscript) {
        "_"
    } else {
        "^"
    };
    if !raw.starts_with(marker) {
        return None;
    }
    let after = &raw[1..];

    // {CONTENT} form
    if after.starts_with('{') {
        let close = after.find('}')?; // index OF '}' in `after`
        let content = &after[1..close]; // inside braces
        if content.contains('\n') {
            return None;
        }
        let end = start + 1 + close + 1; // past '}'
        let id = builder.arena.alloc(OrgNode::new(kind, start, end));
        let op_marker = make_op(builder, start, start + 1, marker);
        builder.arena.append_child(id, op_marker);
        let op_open = make_op(builder, start + 1, start + 2, "{");
        builder.arena.append_child(id, op_open);
        if !content.is_empty() {
            let t = make_text(builder, start + 2, start + 1 + close, content);
            builder.arena.append_child(id, t);
        }
        let close_abs = start + 1 + close;
        let op_close = make_op(builder, close_abs, close_abs + 1, "}");
        builder.arena.append_child(id, op_close);
        return Some(id);
    }

    // WORD form: `*` or sequence of [a-zA-Z0-9+\-.,] ending with [a-zA-Z0-9]
    let word_end = if after.starts_with('*') {
        1
    } else {
        let end_idx = after
            .find(|c: char| !c.is_ascii_alphanumeric() && !"+\\-.,".contains(c))
            .unwrap_or(after.len());
        // Last char must be alphanumeric
        if end_idx == 0
            || !after[..end_idx]
                .chars()
                .last()
                .map(|c| c.is_ascii_alphanumeric())
                .unwrap_or(false)
        {
            return None;
        }
        end_idx
    };

    if word_end == 0 {
        return None;
    }
    let word = &after[..word_end];
    let end = start + 1 + word_end;
    let id = builder.arena.alloc(OrgNode::new(kind, start, end));
    let op_marker = make_op(builder, start, start + 1, marker);
    builder.arena.append_child(id, op_marker);
    let t = make_text(builder, start + 1, end, word);
    builder.arena.append_child(id, t);
    Some(id)
}

// ── Helpers ───────────────────────────────────────────────────────────────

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

// ── Inline Src Block  src_LANG{CODE}  /  src_LANG[OPT]{CODE} ─────────────

/// Try to parse `src_LANG{CODE}` or `src_LANG[OPT]{CODE}`.
/// Called when a `Text` token starts with `src_`.
pub fn try_inline_src(builder: &mut AstBuilder, token: &Token) -> Option<NodeId> {
    let start = token.start;
    let raw: String = builder.line_from(start).to_string();

    if !raw.starts_with("src_") {
        return None;
    }
    // Parse LANG: word chars + hyphens until `[` or `{`
    let after_prefix = &raw[4..];
    let lang_end = after_prefix
        .find(|c: char| !c.is_ascii_alphanumeric() && c != '-' && c != '_')
        .unwrap_or(after_prefix.len());
    if lang_end == 0 {
        return None;
    }
    let lang = &after_prefix[..lang_end];
    let mut pos = 4 + lang_end; // current offset in `raw`

    // Optional [OPTIONS]
    let options = if raw[pos..].starts_with('[') {
        let close = raw[pos..].find(']').map(|i| i + 1)?; // includes ']'
        let opt = raw[pos + 1..pos + close - 1].to_string();
        pos += close;
        Some(opt)
    } else {
        None
    };

    // Required {CODE}
    if !raw[pos..].starts_with('{') {
        return None;
    }
    let brace_open = pos;
    let code_start_offset = pos + 1;
    let close_brace = raw[code_start_offset..]
        .find('}')
        .map(|i| code_start_offset + i)?;
    if raw[code_start_offset..close_brace].contains('\n') {
        return None;
    }
    let code = raw[code_start_offset..close_brace].to_string();
    let end = start + close_brace + 1;

    let id = builder
        .arena
        .alloc(OrgNode::new(NodeType::InlineSrcBlock, start, end));

    // src_ prefix operator
    let op_src = make_op(builder, start, start + 4, "src_");
    builder.arena.append_child(id, op_src);
    // language text
    let lang_node = make_text(builder, start + 4, start + 4 + lang.len(), lang);
    builder.arena.append_child(id, lang_node);
    // optional [options]
    if let Some(ref opt) = options {
        let opt_start = start + 4 + lang_end;
        let op_ob = make_op(builder, opt_start, opt_start + 1, "[");
        builder.arena.append_child(id, op_ob);
        if !opt.is_empty() {
            let ot = make_text(builder, opt_start + 1, opt_start + 1 + opt.len(), opt);
            builder.arena.append_child(id, ot);
        }
        let opt_close = opt_start + 1 + opt.len();
        let op_cb = make_op(builder, opt_close, opt_close + 1, "]");
        builder.arena.append_child(id, op_cb);
    }
    // {code}
    let brace_abs = start + brace_open;
    let op_ob2 = make_op(builder, brace_abs, brace_abs + 1, "{");
    builder.arena.append_child(id, op_ob2);
    if !code.is_empty() {
        let code_abs = brace_abs + 1;
        let ct = make_text(builder, code_abs, code_abs + code.len(), &code);
        builder.arena.append_child(id, ct);
    }
    let close_abs = start + close_brace;
    let op_cb2 = make_op(builder, close_abs, close_abs + 1, "}");
    builder.arena.append_child(id, op_cb2);

    Some(id)
}

// ── Inline Babel Call  call_NAME(ARGS)  [HEADER] variants ────────────────

/// Try to parse `call_NAME(ARGS)`, `call_NAME[H](ARGS)`, or `call_NAME[H](ARGS)[H]`.
pub fn try_inline_babel_call(builder: &mut AstBuilder, token: &Token) -> Option<NodeId> {
    let start = token.start;
    let raw: String = builder.line_from(start).to_string();

    if !raw.starts_with("call_") {
        return None;
    }
    let after_prefix = &raw[5..];
    // NAME
    let name_end = after_prefix
        .find(|c: char| !c.is_ascii_alphanumeric() && c != '-' && c != '_')
        .unwrap_or(after_prefix.len());
    if name_end == 0 {
        return None;
    }
    let name = &after_prefix[..name_end];
    let mut pos = 5 + name_end;

    // Optional pre-header [H]
    let pre_header = if raw[pos..].starts_with('[') {
        let close = raw[pos..].find(']').map(|i| i + 1)?;
        let h = raw[pos + 1..pos + close - 1].to_string();
        pos += close;
        Some(h)
    } else {
        None
    };

    // Required (ARGS)
    if !raw[pos..].starts_with('(') {
        return None;
    }
    let paren_open = pos;
    let args_start = pos + 1;
    let close_paren = raw[args_start..].find(')').map(|i| args_start + i)?;
    if raw[args_start..close_paren].contains('\n') {
        return None;
    }
    let args = raw[args_start..close_paren].to_string();
    pos = close_paren + 1;

    // Optional post-header [H]
    let post_header = if raw[pos..].starts_with('[') {
        let close = raw[pos..].find(']').map(|i| i + 1)?;
        let h = raw[pos + 1..pos + close - 1].to_string();
        pos += close;
        Some(h)
    } else {
        None
    };

    let end = start + pos;
    let id = builder
        .arena
        .alloc(OrgNode::new(NodeType::InlineBabelCall, start, end));

    // call_ prefix
    let op_call = make_op(builder, start, start + 5, "call_");
    builder.arena.append_child(id, op_call);
    // name
    let name_node = make_text(builder, start + 5, start + 5 + name.len(), name);
    builder.arena.append_child(id, name_node);
    // pre-header
    if let Some(ref h) = pre_header {
        let hs = start + 5 + name_end;
        let op_ob = make_op(builder, hs, hs + 1, "[");
        builder.arena.append_child(id, op_ob);
        if !h.is_empty() {
            let ht = make_text(builder, hs + 1, hs + 1 + h.len(), h);
            builder.arena.append_child(id, ht);
        }
        let hc = hs + 1 + h.len();
        let op_cb = make_op(builder, hc, hc + 1, "]");
        builder.arena.append_child(id, op_cb);
    }
    // (args)
    let pa = start + paren_open;
    let op_op = make_op(builder, pa, pa + 1, "(");
    builder.arena.append_child(id, op_op);
    if !args.is_empty() {
        let at = make_text(builder, pa + 1, pa + 1 + args.len(), &args);
        builder.arena.append_child(id, at);
    }
    let pc = start + close_paren;
    let op_cp = make_op(builder, pc, pc + 1, ")");
    builder.arena.append_child(id, op_cp);
    // post-header
    if let Some(ref h) = post_header {
        let hs = start + close_paren + 1;
        let op_ob = make_op(builder, hs, hs + 1, "[");
        builder.arena.append_child(id, op_ob);
        if !h.is_empty() {
            let ht = make_text(builder, hs + 1, hs + 1 + h.len(), h);
            builder.arena.append_child(id, ht);
        }
        let hc = hs + 1 + h.len();
        let op_cb = make_op(builder, hc, hc + 1, "]");
        builder.arena.append_child(id, op_cb);
    }

    Some(id)
}

// ── Diary Sexp timestamp  <%%(EXPR)> ─────────────────────────────────────

/// Try to parse `<%%(EXPR)>` — a diary sexp active timestamp.
/// Called when `<` (AngleOpen) is seen and `%%` follows.
pub fn try_diary_sexp(builder: &mut AstBuilder, token: &Token) -> Option<NodeId> {
    let start = token.start;
    let raw: String = builder.line_from(start).to_string();

    if !raw.starts_with("<%%(") {
        return None;
    }
    // Find closing `>`; content must not span lines
    let close = raw
        .find('>')
        .filter(|_| !raw[..raw.find('>').unwrap_or(0)].contains('\n'))?;
    // Must end with `)`  before `>`
    if !raw[..close].ends_with(')') {
        return None;
    }
    let expr = raw[4..close - 1].to_string(); // between `<%%(` and `)>`
    let end = start + close + 1;

    let id = builder
        .arena
        .alloc(OrgNode::new(NodeType::DiarySexp, start, end));
    let op_open = make_op(builder, start, start + 4, "<%%(");
    builder.arena.append_child(id, op_open);
    if !expr.is_empty() {
        let et = make_text(builder, start + 4, start + 4 + expr.len(), &expr);
        builder.arena.append_child(id, et);
    }
    let close_abs = start + close - 1;
    let op_close = make_op(builder, close_abs, close_abs + 2, ")>");
    builder.arena.append_child(id, op_close);

    Some(id)
}

// ── LaTeX fragments  $…$  $$…$$  \(…\)  \[…\]  (Org Syntax §5.7) ───────────

/// Try to parse a LaTeX fragment starting at `$` or `\`, on one line.
pub fn try_latex_fragment(builder: &mut AstBuilder, token: &Token) -> Option<NodeId> {
    let start = token.start;
    let line = builder.line_from(start).to_string();
    if let Some(len) = named_fragment_len(&line) {
        return Some(named_fragment(builder, start, &line[..len]));
    }
    let after_dollar = start > 0 && builder.input_slice(start - 1, start) == "$";
    let (open, body_len, close) = delimited_fragment(&line)
        .or_else(|| (!after_dollar).then(|| dollar_fragment(&line)).flatten())?;
    let fragment_id = builder.arena.alloc(OrgNode::new(
        NodeType::LatexFragment,
        start,
        start + open.len() + body_len + close.len(),
    ));
    let body_start = start + open.len();
    let parts = [
        Some(make_op(builder, start, body_start, open)),
        (body_len > 0).then(|| {
            make_text(
                builder,
                body_start,
                body_start + body_len,
                &line[open.len()..open.len() + body_len],
            )
        }),
        Some(make_op(
            builder,
            body_start + body_len,
            body_start + body_len + close.len(),
            close,
        )),
    ];
    parts
        .into_iter()
        .flatten()
        .for_each(|id| builder.arena.append_child(fragment_id, id));
    Some(fragment_id)
}

/// `\NAME` with brackets, a single leaf: `value` holds the whole fragment.
fn named_fragment(builder: &mut AstBuilder, start: usize, raw: &str) -> NodeId {
    let mut fragment = OrgNode::new(NodeType::LatexFragment, start, start + raw.len());
    fragment.value = Some(raw.to_string());
    let fragment_id = builder.arena.alloc(fragment);
    let text_id = make_text(builder, start, start + raw.len(), raw);
    builder.arena.append_child(fragment_id, text_id);
    fragment_id
}

/// Org Syntax §5.7 `\NAME BRACKETS`: ASCII letters that are no entity name,
/// an optional `*`, then any number of `[…]` or `{…}` groups on one line.
fn named_fragment_len(line: &str) -> Option<usize> {
    let rest = line.strip_prefix('\\')?;
    let name_len = rest
        .find(|c: char| !c.is_ascii_alphabetic())
        .unwrap_or(rest.len());
    if name_len == 0 || super::entity::ENTITIES.contains(&&rest[..name_len]) {
        return None;
    }
    let star_len = usize::from(rest[name_len..].starts_with('*'));
    let mut len = 1 + name_len + star_len;
    while let Some(group_len) = bracket_group_len(&line[len..]) {
        len += group_len;
    }
    Some(len)
}

/// `[CONTENTS]` without `{}[]` or `{CONTENTS}` without `{}`, on one line.
fn bracket_group_len(text: &str) -> Option<usize> {
    let (close, forbidden): (char, &str) = match text.chars().next()? {
        '[' => (']', "{}[\n"),
        '{' => ('}', "{\n"),
        _ => return None,
    };
    let body_end = text[1..].find(|c: char| c == close || forbidden.contains(c))? + 1;
    text[body_end..].starts_with(close).then_some(body_end + 1)
}

/// `\(…\)`, `\[…\]` and `$$…$$`: (opening, body length, closing).
fn delimited_fragment(line: &str) -> Option<(&'static str, usize, &'static str)> {
    let (open, close) = [("\\(", "\\)"), ("\\[", "\\]"), ("$$", "$$")]
        .into_iter()
        .find(|(open, _)| line.starts_with(open))?;
    let body_len = line[open.len()..].find(close)?;
    (open != "$$" || body_len > 0).then_some((open, body_len, close))
}

/// `$C$` or `$BORDER BODY BORDER$`, closed before punctuation, whitespace or
/// the end of the line; never preceded by `$`.
fn dollar_fragment(line: &str) -> Option<(&'static str, usize, &'static str)> {
    let body = line.strip_prefix('$')?;
    let body_len = body.find('$')?;
    let content = &body[..body_len];
    let first = content.chars().next()?;
    let last = content.chars().last()?;
    let borders_ok = if content.chars().count() == 1 {
        !first.is_whitespace() && !".,?;\"".contains(first)
    } else {
        !first.is_whitespace()
            && !".,;$".contains(first)
            && !last.is_whitespace()
            && !".,$".contains(last)
    };
    let post = body[body_len + 1..].chars().next();
    let post_ok = post.is_none_or(is_fragment_post);
    (borders_ok && post_ok).then_some(("$", body_len, "$"))
}

/// Character allowed after a closing `$`: Emacs `org-latex-regexps` POST,
/// i.e. whitespace or a punctuation, parenthesis or string-quote syntax class
/// in the Org syntax table. ASCII is exact (checked against Emacs);
/// non-ASCII uses punctuation ranges that agree with sampled Emacs results
/// (`。—«»“…‰，、` yes, `·×∑÷±€¶：` and emoji no).
fn is_fragment_post(character: char) -> bool {
    const ASCII_POST: &str = "!\"#'(),.:;<>?@[]^`{}";
    if character.is_ascii() {
        return character.is_ascii_whitespace() || ASCII_POST.contains(character);
    }
    character.is_whitespace() || is_non_ascii_punctuation(character)
}

fn is_non_ascii_punctuation(character: char) -> bool {
    matches!(
        character,
        '\u{a1}' | '\u{a7}' | '\u{ab}' | '\u{bb}' | '\u{bf}' | '\u{ff0c}'
            | '\u{2010}'..='\u{2027}'
            | '\u{2030}'..='\u{205e}'
            | '\u{3001}'..='\u{3003}'
            | '\u{3008}'..='\u{3011}'
            | '\u{3014}'..='\u{301f}'
    )
}
