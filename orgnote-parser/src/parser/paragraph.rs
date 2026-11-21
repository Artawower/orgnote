use crate::types::{arena::Arena, node::NodeId, node::OrgNode, node_type::NodeType};

/// Returns `true` if this node type can live inside a `Paragraph`.
pub fn is_paragraph_able(node_type: NodeType) -> bool {
    matches!(
        node_type,
        NodeType::Text
            | NodeType::Indent
            | NodeType::Bold
            | NodeType::Italic
            | NodeType::StrikeThrough
            | NodeType::InlineCode
            | NodeType::Verbatim
            | NodeType::Underline
            | NodeType::Link
            | NodeType::RawLink
            | NodeType::LinkUrl
            | NodeType::LinkName
            | NodeType::Date
            | NodeType::DateRange
            | NodeType::Checkbox
            | NodeType::Progress
            | NodeType::Entity
            | NodeType::LatexFragment
            | NodeType::PlanningKeyword
            | NodeType::LineBreak
            | NodeType::ExportSnippet
            | NodeType::Target
            | NodeType::RadioTarget
            | NodeType::Macro
            | NodeType::Subscript
            | NodeType::Superscript
            | NodeType::FootnoteReference
            | NodeType::InlineSrcBlock
            | NodeType::InlineBabelCall
            | NodeType::DiarySexp
            | NodeType::Unresolved
            | NodeType::NewLine
    )
}

/// Post-processing pass: wrap paragraph-able children of `Root` and `Section`
/// into `Paragraph` nodes.
pub fn wrap_paragraphs(arena: &mut Arena) {
    let targets: Vec<NodeId> = (0..arena.len())
        .map(NodeId)
        .filter(|&id| {
            let t = arena.get(id).node_type;
            t == NodeType::Root || t == NodeType::Section
        })
        .collect();

    for container_id in targets {
        wrap_children(arena, container_id);
    }
}

fn wrap_children(arena: &mut Arena, container_id: NodeId) {
    let children: Vec<NodeId> = arena.get(container_id).children.clone();
    let mut new_children: Vec<NodeId> = Vec::new();
    // `para_buf`: content of the open paragraph.
    let mut para_buf: Vec<NodeId> = Vec::new();
    // `pending`: newlines and indents since the last paragraph content.
    let mut pending: Vec<NodeId> = Vec::new();

    for &child_id in &children {
        let child_type = arena.get(child_id).node_type;
        if !is_paragraph_able(child_type) {
            flush_paragraph(arena, container_id, &mut para_buf, &mut new_children);
            new_children.append(&mut pending);
            new_children.push(child_id);
            continue;
        }
        if matches!(child_type, NodeType::NewLine | NodeType::Indent) {
            pending.push(child_id);
            continue;
        }
        let breaks = pending.iter().filter(|&&id| is_newline(arena, id)).count();
        if para_buf.is_empty() || breaks >= 2 {
            // A blank line (also a whitespace-only one) ends the paragraph; the
            // new one starts at its first line, indent included.
            flush_paragraph(arena, container_id, &mut para_buf, &mut new_children);
            let line_start = pending
                .iter()
                .rposition(|&id| is_newline(arena, id))
                .map_or(0, |index| index + 1);
            new_children.extend(pending.drain(..line_start));
        }
        para_buf.append(&mut pending);
        para_buf.push(child_id);
    }

    flush_paragraph(arena, container_id, &mut para_buf, &mut new_children);
    new_children.append(&mut pending);
    arena.get_mut(container_id).children = new_children;
}

fn is_newline(arena: &Arena, node_id: NodeId) -> bool {
    arena.get(node_id).is(NodeType::NewLine)
}

fn flush_paragraph(
    arena: &mut Arena,
    parent_id: NodeId,
    buf: &mut Vec<NodeId>,
    out: &mut Vec<NodeId>,
) {
    if buf.is_empty() {
        return;
    }

    // Only create a Paragraph when there is real non-whitespace content.
    let has_content = buf.iter().any(|&id| {
        !matches!(
            arena.get(id).node_type,
            NodeType::NewLine | NodeType::Indent
        )
    });

    if has_content {
        let para_start = arena.get(*buf.first().unwrap()).start;
        let para_end = arena.get(*buf.last().unwrap()).end;
        let para_id = arena.alloc(OrgNode::new(NodeType::Paragraph, para_start, para_end));
        arena.get_mut(para_id).parent = Some(parent_id);
        for &child_id in buf.iter() {
            arena.get_mut(child_id).parent = Some(para_id);
            arena.get_mut(para_id).children.push(child_id);
        }
        out.push(para_id);
    } else {
        // Whitespace-only buffer: emit as-is (no paragraph wrapper).
        out.extend_from_slice(buf);
    }

    buf.clear();
}
