use crate::parser::builder::AstBuilder;
use crate::types::{node::NodeId, node::OrgNode, node_type::NodeType};

/// Nodes of a block header being built: the block, its header and the
/// `#+begin_…` keyword (whose single text child holds the whole line).
pub struct HeaderNodes {
    pub block_id: NodeId,
    pub header_id: NodeId,
    pub kw_id: NodeId,
}

/// Split `#+begin_src js :tangle no` as TS does: keyword(text "#+begin_src ",
/// srcLanguage "js "), then one blockProperty per `:key value` header
/// argument. The first word is the `language` property of block and keyword.
pub fn attach_language(builder: &mut AstBuilder, nodes: &HeaderNodes, text: &str) {
    let Some(spec_start) = language_spec_start(text) else {
        return;
    };
    let kw_start = builder.arena.get(nodes.kw_id).start;
    let spec = &text[spec_start..];
    let args_start = spec_start + header_args_offset(spec);
    let language_end = if spec.starts_with(':') {
        spec_start
    } else {
        args_start
    };
    truncate_keyword_text(builder, nodes.kw_id, &text[..spec_start]);
    if language_end > spec_start {
        let language = &text[spec_start..language_end];
        add_language(builder, nodes, language, kw_start + spec_start);
    }
    builder.arena.get_mut(nodes.kw_id).end = kw_start + language_end;
    let args = &text[language_end..];
    for (start, end) in header_arg_ranges(args) {
        let arg_start = kw_start + language_end + start;
        add_header_arg(builder, nodes.header_id, &args[start..end], arg_start);
    }
}

/// Offset of the language spec after `#+begin_src ` / `#+begin_export `.
/// ASCII lowercasing keeps byte offsets valid for `text`; the offset skips
/// one separator character, whatever its UTF-8 width.
fn language_spec_start(text: &str) -> Option<usize> {
    let lower = text.to_ascii_lowercase();
    let keyword_end = ["begin_src", "begin_export"]
        .iter()
        .find_map(|name| lower.find(name).map(|index| index + name.len()))?;
    let after = &text[keyword_end..];
    let separator = after.chars().next().filter(|c| c.is_whitespace())?;
    let has_spec = !after.trim_start().is_empty();
    has_spec.then_some(keyword_end + separator.len_utf8())
}

/// Offset of the first `:arg` that starts a word, or the spec length.
fn header_args_offset(spec: &str) -> usize {
    header_arg_starts(spec).next().unwrap_or(spec.len())
}

fn header_arg_starts(spec: &str) -> impl Iterator<Item = usize> + '_ {
    spec.char_indices()
        .filter(move |&(index, character)| {
            character == ':' && (index == 0 || spec[..index].ends_with([' ', '\t']))
        })
        .map(|(index, _)| index)
}

fn header_arg_ranges(args: &str) -> Vec<(usize, usize)> {
    let starts = header_arg_starts(args).collect::<Vec<_>>();
    let ends = starts
        .iter()
        .skip(1)
        .copied()
        .chain(std::iter::once(args.len()));
    starts.iter().copied().zip(ends).collect()
}

/// Keep only the `#+begin_src ` prefix: the rest of the line is rebuilt as
/// language and header arguments, whatever text children the line had.
fn truncate_keyword_text(builder: &mut AstBuilder, kw_id: NodeId, prefix: &str) {
    let Some(&text_id) = builder.arena.get(kw_id).children.first() else {
        return;
    };
    builder.arena.get_mut(kw_id).children.truncate(1);
    let text = builder.arena.get_mut(text_id);
    text.end = text.start + prefix.len();
    text.value = Some(prefix.to_string());
}

fn add_language(builder: &mut AstBuilder, nodes: &HeaderNodes, language: &str, start: usize) {
    let mut node = OrgNode::new(NodeType::SrcLanguage, start, start + language.len());
    node.value = Some(language.to_string());
    let language_id = builder.arena.alloc(node);
    builder.arena.append_child(nodes.kw_id, language_id);
    let name = language
        .split_whitespace()
        .next()
        .unwrap_or_default()
        .to_string();
    for id in [nodes.block_id, nodes.kw_id] {
        let properties = builder.arena.get_mut(id).properties.get_or_insert_default();
        properties.insert("language".to_string(), name.clone());
    }
}

/// `:tangle no ` → blockProperty(text ":tangle", text " no ").
fn add_header_arg(builder: &mut AstBuilder, header_id: NodeId, arg: &str, start: usize) {
    let key_len = arg.find([' ', '\t']).unwrap_or(arg.len());
    let property_id = builder.arena.alloc(OrgNode::new(
        NodeType::BlockProperty,
        start,
        start + arg.len(),
    ));
    let key_id = builder.create_text(&arg[..key_len], start);
    builder.arena.append_child(property_id, key_id);
    if key_len < arg.len() {
        let value_id = builder.create_text(&arg[key_len..], start + key_len);
        builder.arena.append_child(property_id, value_id);
    }
    builder.arena.append_child(header_id, property_id);
}
