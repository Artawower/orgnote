use crate::parser::{builder::AstBuilder, context::ParseContext};
use crate::tokenizer::token::Token;

use crate::types::{
    arena::Arena, config::ParserConfig, node::NodeId, node::OrgNode, node_type::NodeType,
};

/// Prefixes that start a network URL, matched case-insensitively, as in the
/// TS `httpLinkRegexp`.
const NETWORK_URL_PREFIXES: &[&str] = &["https://", "http://", "ftp://", "file://", "www.", "ftp."];

/// Length of the network URL at the start of `text`: a known prefix and the
/// non-whitespace characters after it (at least one).
pub fn network_url_len(text: &str) -> Option<usize> {
    let prefix_len = NETWORK_URL_PREFIXES
        .iter()
        .find(|prefix| {
            text.get(..prefix.len())
                .is_some_and(|start| start.eq_ignore_ascii_case(prefix))
        })?
        .len();
    let rest = &text[prefix_len..];
    let url_len = rest.find(char::is_whitespace).unwrap_or(rest.len());
    (url_len > 0).then_some(prefix_len + url_len)
}

/// Link URL prefixes with their own `linkType`, as in TS `linkTypes`.
const LINK_TYPES: &[&str] = &[
    "img",
    "id",
    "raw",
    "file",
    "network",
    "attachment",
    "docview",
    "news",
    "mailto",
    "mhe",
    "rmail",
    "gnus",
    "bbdb",
    "irc",
    "help",
    "info",
    "shell",
    "elisp",
];
const IMAGE_LINK: &str = "image";
const NETWORK_LINK: &str = "network";
const RAW_LINK: &str = "raw";

pub fn handle_open_bracket(
    builder: &mut AstBuilder,
    _ctx: &mut ParseContext,
    token: &Token,
) -> Option<NodeId> {
    let end = find_link_end(
        builder.input_slice(token.start, builder.input_len()),
        token.start,
    )?;
    build_link(builder, token.start, end)
}

/// Build a link node matching JS structure:
///
/// ```text
/// link [start-end]
///   operator [start, start+1]   "["
///   linkUrl [start+1, url_end]
///     operator [start+1, start+2]  "["
///     text [start+2, start+2+url_len]  url
///     operator [url_end-1, url_end]  "]"
///   linkName [url_end, end-1]      (optional)
///     operator  "["
///     text  name
///     operator  "]"
///   operator [end-1, end]  "]"
/// ```
fn build_link(builder: &mut AstBuilder, start: usize, end: usize) -> Option<NodeId> {
    let raw = builder.input_slice(start, end).to_string();
    let inner = raw.strip_prefix("[[")?.strip_suffix("]]")?;
    let (url, name) = split_link_parts(inner);

    let link_id = builder
        .arena
        .alloc(OrgNode::new(NodeType::Link, start, end));

    // Outer opening "[" at `start`
    let op_outer_open = make_operator(builder, start, start + 1, "[");
    builder.arena.append_child(link_id, op_outer_open);

    // linkUrl: starts at start+1, spans "["url"]"
    let url_open = start + 1; // position of inner "["
    let url_text = start + 2; // position of url text
    let url_close = url_text + url.len(); // position of inner "]"

    let url_id = builder
        .arena
        .alloc(OrgNode::new(NodeType::LinkUrl, url_open, url_close + 1));
    let op_url_open = make_operator(builder, url_open, url_open + 1, "[");
    builder.arena.append_child(url_id, op_url_open);
    if !url.is_empty() {
        let text_id = builder.create_text(url, url_text);
        builder.arena.append_child(url_id, text_id);
    }
    let op_url_close = make_operator(builder, url_close, url_close + 1, "]");
    builder.arena.append_child(url_id, op_url_close);
    builder.arena.append_child(link_id, url_id);

    if let Some(name) = name {
        // "][" separator occupies url_close+1 .. url_close+2 (the "[" of name)
        // linkName: starts at url_close+1, spans "["name"]"
        let name_open = url_close + 1; // "["
        let name_text = url_close + 2; // name text start
        let name_close = name_text + name.len(); // "]"

        let name_id =
            builder
                .arena
                .alloc(OrgNode::new(NodeType::LinkName, name_open, name_close + 1));
        let op_name_open = make_operator(builder, name_open, name_open + 1, "[");
        builder.arena.append_child(name_id, op_name_open);
        if !name.is_empty() {
            let text_id = builder.create_text(name, name_text);
            builder.arena.append_child(name_id, text_id);
        }
        let op_name_close = make_operator(builder, name_close, name_close + 1, "]");
        builder.arena.append_child(name_id, op_name_close);
        builder.arena.append_child(link_id, name_id);
    }

    // Outer closing "]" at `end-1`
    let op_outer_close = make_operator(builder, end - 1, end, "]");
    builder.arena.append_child(link_id, op_outer_close);

    Some(link_id)
}

fn make_operator(builder: &mut AstBuilder, start: usize, end: usize, value: &str) -> NodeId {
    let mut n = OrgNode::new(NodeType::Operator, start, end);
    n.value = Some(value.to_string());
    builder.arena.alloc(n)
}

fn find_link_end(input: &str, offset: usize) -> Option<usize> {
    if !input.starts_with("[[") {
        return None;
    }
    input.find("]]").map(|index| offset + index + 2)
}

fn split_link_parts(inner: &str) -> (&str, Option<&str>) {
    inner
        .split_once("][")
        .map_or((inner, None), |(url, name)| (url, Some(name)))
}

pub fn is_image_url(url: &str, extensions: &[String]) -> bool {
    let lower = url.to_lowercase();
    extensions
        .iter()
        .any(|extension| lower.ends_with(&extension.to_lowercase()))
}

pub fn find_link_url(arena: &Arena, link_id: NodeId) -> Option<String> {
    let link = arena.get(link_id);
    for &child_id in &link.children {
        if arena.get(child_id).node_type == NodeType::LinkUrl {
            let url_node = arena.get(child_id);
            for &text_id in &url_node.children {
                let text = arena.get(text_id);
                if text.node_type == NodeType::Text {
                    return text.value.clone();
                }
            }
        }
    }
    None
}

/// `linkType` of a link URL: image extension, known `prefix:`, network URL
/// or raw, in the TS order.
pub fn classify_link(url: &str, config: &ParserConfig) -> &'static str {
    if is_image_url(url, &config.img_extensions) {
        return IMAGE_LINK;
    }
    if let Some(prefix) = LINK_TYPES.iter().find(|prefix| {
        url.strip_prefix(**prefix)
            .is_some_and(|rest| rest.starts_with(':'))
    }) {
        return prefix;
    }
    if network_url_len(url).is_some() {
        return NETWORK_LINK;
    }
    RAW_LINK
}

/// Set `link_type` on every `link` node of the arena.
pub fn annotate_link_types_in(
    arena: &mut Arena,
    config: &ParserConfig,
    ids: std::ops::Range<usize>,
) {
    for link_id in ids.map(NodeId) {
        if !arena.get(link_id).is(NodeType::Link) {
            continue;
        }
        let link_type = find_link_url(arena, link_id).map(|url| classify_link(&url, config));
        arena.get_mut(link_id).link_type = link_type;
    }
}
