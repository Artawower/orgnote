use std::collections::HashMap;

use super::timestamp::parse_org_timestamp;
use super::types::{ClockEntry, Heading, MetaInfo, OrgDate};
use crate::parser::handlers::link::{find_link_url, is_image_url};
use crate::types::{arena::Arena, config::ParserConfig, node::NodeId, node_type::NodeType};

pub fn collect(arena: &Arena, stop_at_non_root: bool) -> MetaInfo {
    collect_with_config(arena, stop_at_non_root, &ParserConfig::default())
}

pub fn collect_with_config(
    arena: &Arena,
    stop_at_non_root: bool,
    config: &ParserConfig,
) -> MetaInfo {
    let mut walk = MetaWalk::new(arena, stop_at_non_root);
    while !walk.step(arena, config, usize::MAX) {}
    walk.finish()
}

pub struct MetaWalk {
    stop_at_non_root: bool,
    pending: Vec<(NodeId, bool)>,
    meta: MetaInfo,
}

impl MetaWalk {
    pub fn new(arena: &Arena, stop_at_non_root: bool) -> Self {
        Self {
            stop_at_non_root,
            pending: vec![(arena.root_id(), false)],
            meta: MetaInfo::default(),
        }
    }

    pub fn step(&mut self, arena: &Arena, config: &ParserConfig, max_nodes: usize) -> bool {
        for _ in 0..max_nodes {
            let Some((node_id, inside_non_root)) = self.pending.pop() else {
                return true;
            };
            self.visit(arena, config, node_id, inside_non_root);
        }
        self.pending.is_empty()
    }

    pub fn finish(self) -> MetaInfo {
        self.meta
    }

    fn visit(
        &mut self,
        arena: &Arena,
        config: &ParserConfig,
        node_id: NodeId,
        inside_non_root: bool,
    ) {
        if self.stop_at_non_root && inside_non_root {
            return;
        }

        collect_from_keyword(arena, node_id, &mut self.meta);
        collect_from_property(arena, node_id, &mut self.meta);
        collect_image(arena, node_id, &mut self.meta, &config.img_extensions);
        collect_heading(arena, node_id, &mut self.meta);
        collect_connected_note(arena, node_id, &mut self.meta);

        let node = arena.get(node_id);
        let is_structural = matches!(node.node_type, NodeType::Headline | NodeType::Section);
        self.pending
            .extend(node.section.map(|section| (section, true)));
        self.pending.extend(node.title.map(|title| (title, true)));
        self.pending.extend(
            node.children
                .iter()
                .rev()
                .map(|&child| (child, inside_non_root || is_structural)),
        );
    }
}

// ── Keyword collector ─────────────────────────────────────────────────────────

fn collect_from_keyword(arena: &Arena, node_id: NodeId, meta: &mut MetaInfo) {
    let node = arena.get(node_id);
    if node.node_type != NodeType::Keyword {
        return;
    }
    // Skip keywords inside BlockHeader / BlockFooter
    if let Some(parent_id) = node.parent {
        let parent_type = arena.get(parent_id).node_type;
        if matches!(parent_type, NodeType::BlockHeader | NodeType::BlockFooter) {
            return;
        }
    }

    // `#+KEY: VALUE` needs its colon; a bare `#+BEGIN_SRC` line is no keyword.
    let has_colon = node
        .children
        .first()
        .is_some_and(|&id| arena.raw_value(id).contains(':'));
    if !has_colon {
        return;
    }
    let (key, value) = extract_keyword_kv(arena, node_id);
    apply_to_meta(meta, &key, &value);
}

fn extract_keyword_kv(arena: &Arena, kw_id: NodeId) -> (String, String) {
    let node = arena.get(kw_id);
    let key = node
        .children
        .first()
        .and_then(|&id| arena.get(id).value.as_deref())
        .unwrap_or("")
        .trim_start_matches("#+")
        .trim_end()
        .trim_end_matches(':')
        .to_lowercase();

    let value = node
        .children
        .iter()
        .skip(1)
        .map(|&id| arena.raw_value(id))
        .collect::<String>()
        .trim()
        .to_string();

    (key, value)
}

fn apply_to_meta(meta: &mut MetaInfo, key: &str, value: &str) {
    match key {
        "title" => meta.title = Some(value.to_string()),
        "id" => meta.id = Some(value.to_string()),
        "description" => meta.description = Some(value.to_string()),
        "category" => meta.category = Some(value.to_string()),
        "filetags" => {
            let tags = value
                .split(':')
                .filter(|s| !s.trim().is_empty())
                .map(str::to_string);
            meta.file_tags.get_or_insert_with(Vec::new).extend(tags);
        }
        "published" => {
            meta.extra.insert(
                "published".to_string(),
                serde_json::Value::Bool(value.to_lowercase() == "true"),
            );
        }
        _ if !key.is_empty() => {
            meta.extra.insert(
                key.to_string(),
                serde_json::Value::String(value.to_string()),
            );
        }
        _ => {}
    }
}

// ── Property collector ────────────────────────────────────────────────────────

fn collect_from_property(arena: &Arena, node_id: NodeId, meta: &mut MetaInfo) {
    let node = arena.get(node_id);
    if node.node_type != NodeType::Property {
        return;
    }
    if let Some(parent_id) = node.parent
        && arena.get(parent_id).node_type != NodeType::PropertyDrawer
    {
        return;
    }

    let props = node.properties.as_ref().cloned().unwrap_or_default();
    let key = props.get("key").cloned().unwrap_or_default().to_lowercase();
    let value = props.get("value").cloned().unwrap_or_default();
    apply_to_meta(meta, &key, &value);
}

// ── Image collector ────────────────────────────────────────────────────────────

fn collect_image(arena: &Arena, node_id: NodeId, meta: &mut MetaInfo, extensions: &[String]) {
    let node = arena.get(node_id);
    if node.node_type != NodeType::Link {
        return;
    }
    let url = match find_link_url(arena, node_id) {
        Some(u) => u,
        None => return,
    };
    if is_image_url(&url, extensions) {
        meta.images.get_or_insert_with(Vec::new).push(url);
    }
}

// ── Heading collector ─────────────────────────────────────────────────────────

fn collect_heading(arena: &Arena, node_id: NodeId, meta: &mut MetaInfo) {
    let node = arena.get(node_id);
    if node.node_type != NodeType::Headline {
        return;
    }

    let mut heading = Heading {
        level: node.level.unwrap_or(1),
        title: extract_title_text(arena, node_id),
        start: node.start,
        end: node.end,
        priority: title_text(arena, node, NodeType::Priority)
            .map(|priority| priority.replace('#', "")),
        tags: title_values(arena, node, NodeType::TagList),
        todo_keyword: title_value(arena, node, NodeType::TodoKeyword),
        ..Default::default()
    };
    collect_planning(arena, node, &mut heading);
    collect_clocks(arena, node, &mut heading);
    meta.headings.get_or_insert_with(Vec::new).push(heading);
}

fn extract_title_text(arena: &Arena, headline_id: NodeId) -> String {
    let node = arena.get(headline_id);
    let Some(title_id) = node.title else {
        return String::new();
    };
    let mut text = String::new();
    collect_title_text(arena, title_id, &mut text);
    text.trim().to_string()
}

fn collect_title_text(arena: &Arena, node_id: NodeId, out: &mut String) {
    let node = arena.get(node_id);
    if matches!(
        node.node_type,
        NodeType::Operator
            | NodeType::NewLine
            | NodeType::Indent
            | NodeType::TodoKeyword
            | NodeType::Priority
            | NodeType::TagList
            | NodeType::Progress
    ) {
        return;
    }
    // `a_b` is not markup: sub/superscripts keep their source text.
    if matches!(node.node_type, NodeType::Subscript | NodeType::Superscript) {
        out.push_str(&arena.raw_value(node_id));
        return;
    }
    // Every other leaf (text, raw link, entity, …) keeps its value.
    if node.children.is_empty() {
        out.push_str(node.value.as_deref().unwrap_or_default());
        return;
    }
    node.children
        .iter()
        .for_each(|child| collect_title_text(arena, *child, out));
}

fn title_node(
    arena: &Arena,
    headline: &crate::types::node::OrgNode,
    kind: NodeType,
) -> Option<NodeId> {
    let title = arena.get(headline.title?);
    title
        .children
        .iter()
        .copied()
        .find(|child| arena.get(*child).node_type == kind)
}

fn title_value(
    arena: &Arena,
    headline: &crate::types::node::OrgNode,
    kind: NodeType,
) -> Option<String> {
    arena.get(title_node(arena, headline, kind)?).value.clone()
}

fn title_text(
    arena: &Arena,
    headline: &crate::types::node::OrgNode,
    kind: NodeType,
) -> Option<String> {
    let node = arena.get(title_node(arena, headline, kind)?);
    node.children
        .iter()
        .filter_map(|child| arena.get(*child).value.as_deref())
        .find(|value| !matches!(*value, "[" | "]" | ":"))
        .map(str::to_string)
}

fn title_values(
    arena: &Arena,
    headline: &crate::types::node::OrgNode,
    kind: NodeType,
) -> Option<Vec<String>> {
    let node = arena.get(title_node(arena, headline, kind)?);
    let values = node
        .children
        .iter()
        .filter_map(|child| {
            let child = arena.get(*child);
            (child.node_type == NodeType::Text)
                .then(|| child.value.clone())
                .flatten()
        })
        .collect::<Vec<_>>();
    (!values.is_empty()).then_some(values)
}

fn collect_planning(arena: &Arena, headline: &crate::types::node::OrgNode, heading: &mut Heading) {
    let Some(section_id) = headline.section else {
        return;
    };
    arena
        .get(section_id)
        .children
        .iter()
        .copied()
        .filter(|child| arena.get(*child).node_type == NodeType::Planning)
        .for_each(|planning| collect_planning_node(arena, planning, heading));
}

fn collect_planning_node(arena: &Arena, planning_id: NodeId, heading: &mut Heading) {
    let children = &arena.get(planning_id).children;
    for (index, child_id) in children.iter().enumerate() {
        let keyword = arena.get(*child_id);
        if keyword.node_type != NodeType::PlanningKeyword {
            continue;
        }
        // A keyword's date must come before the next keyword (`SCHEDULED:
        // DEADLINE: <d>` gives only DEADLINE a date).
        let Some(date_id) = children[index + 1..]
            .iter()
            .copied()
            .take_while(|child| arena.get(*child).node_type != NodeType::PlanningKeyword)
            .find(|child| {
                matches!(
                    arena.get(*child).node_type,
                    NodeType::Date | NodeType::DateRange
                )
            })
        else {
            continue;
        };
        let Some(date) = parse_date_node(arena, date_id) else {
            continue;
        };
        match keyword.value.as_deref() {
            Some("SCHEDULED:") => heading.scheduled = Some(date),
            Some("DEADLINE:") => heading.deadline = Some(date),
            Some("CLOSED:") => heading.closed = Some(date),
            _ => {}
        }
    }
}

fn parse_date_node(arena: &Arena, node_id: NodeId) -> Option<OrgDate> {
    let node = arena.get(node_id);
    if node.node_type == NodeType::DateRange {
        let dates = node
            .children
            .iter()
            .copied()
            .filter(|child| arena.get(*child).node_type == NodeType::Date)
            .collect::<Vec<_>>();
        let mut date = parse_single_date(arena, *dates.first()?)?;
        date.to = parse_single_date(arena, *dates.get(1)?)?.date.into();
        date.start = node.start;
        date.end = node.end;
        return Some(date);
    }
    let mut date = parse_single_date(arena, node_id)?;
    date.start = node.start;
    date.end = node.end;
    Some(date)
}

fn parse_single_date(arena: &Arena, node_id: NodeId) -> Option<OrgDate> {
    let node = arena.get(node_id);
    let raw = node
        .children
        .iter()
        .filter_map(|child| arena.get(*child).value.as_deref())
        .collect::<String>();
    parse_org_timestamp(&raw)
}

fn collect_clocks(arena: &Arena, headline: &crate::types::node::OrgNode, heading: &mut Heading) {
    let Some(section_id) = headline.section else {
        return;
    };
    let mut clocks = Vec::new();
    collect_clocks_from_node(arena, section_id, &mut clocks);
    if !clocks.is_empty() {
        heading.clocks = Some(clocks);
    }
}

fn collect_clocks_from_node(arena: &Arena, node_id: NodeId, clocks: &mut Vec<ClockEntry>) {
    for child_id in arena.get(node_id).children.iter().copied() {
        let child = arena.get(child_id);
        if child.node_type == NodeType::Headline {
            continue;
        }
        if child.node_type == NodeType::Clock {
            clocks.push(parse_clock(arena, child_id));
            continue;
        }
        collect_clocks_from_node(arena, child_id, clocks);
    }
}

fn parse_clock(arena: &Arena, clock_id: NodeId) -> ClockEntry {
    let clock = arena.get(clock_id);
    let date = clock.children.iter().copied().find(|child| {
        matches!(
            arena.get(*child).node_type,
            NodeType::Date | NodeType::DateRange
        )
    });
    let parsed = date.and_then(|date_id| parse_date_node(arena, date_id));
    ClockEntry {
        start: clock.start,
        end: clock.end,
        date: parsed.as_ref().map(|date| date.date.clone()),
        to: parsed.and_then(|date| date.to),
    }
}

// ── Connected notes collector ─────────────────────────────────────────────────

fn find_link_name(arena: &Arena, link_id: NodeId) -> Option<String> {
    let link = arena.get(link_id);
    for &child_id in &link.children {
        if arena.get(child_id).node_type == NodeType::LinkName {
            let name_node = arena.get(child_id);
            for &text_id in &name_node.children {
                let text = arena.get(text_id);
                if text.node_type == NodeType::Text {
                    return text.value.clone();
                }
            }
        }
    }
    None
}

fn collect_connected_note(arena: &Arena, node_id: NodeId, meta: &mut MetaInfo) {
    let node = arena.get(node_id);
    if node.node_type != NodeType::Link {
        return;
    }
    let url = match find_link_url(arena, node_id) {
        Some(u) => u,
        None => return,
    };
    if !url.starts_with("id:") {
        return;
    }
    let id = url[3..].to_string();
    let name = find_link_name(arena, node_id).unwrap_or_default();
    meta.connected_notes
        .get_or_insert_with(HashMap::new)
        .insert(id, name);
}
