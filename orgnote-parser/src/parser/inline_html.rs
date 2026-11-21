use crate::types::{arena::Arena, node::NodeId, node::OrgNode, node_type::NodeType};

const HTML_KEYWORD: &str = "#+html:";

/// Post-processing pass, as in TS: consecutive `#+html:` keyword lines (with
/// their newlines) of a Root or Section become one `inlineHtml` node.
pub fn wrap_inline_html(arena: &mut Arena) {
    let containers = (0..arena.len())
        .map(NodeId)
        .filter(|&id| arena.get(id).is(NodeType::Root) || arena.get(id).is(NodeType::Section))
        .collect::<Vec<_>>();
    containers
        .into_iter()
        .for_each(|container_id| wrap_children(arena, container_id));
}

fn wrap_children(arena: &mut Arena, container_id: NodeId) {
    let children = arena.get(container_id).children.clone();
    let mut wrapped = Vec::new();
    let mut run = Vec::new();
    for child_id in children {
        let continues_run = is_html_keyword(arena, child_id)
            || (!run.is_empty()
                && arena.get(child_id).is(NodeType::NewLine)
                && ends_with_keyword(arena, &run));
        if continues_run {
            run.push(child_id);
            continue;
        }
        flush_run(arena, container_id, &mut run, &mut wrapped);
        wrapped.push(child_id);
    }
    flush_run(arena, container_id, &mut run, &mut wrapped);
    arena.get_mut(container_id).children = wrapped;
}

fn is_html_keyword(arena: &Arena, node_id: NodeId) -> bool {
    let node = arena.get(node_id);
    node.is(NodeType::Keyword)
        && node.children.first().is_some_and(|&key| {
            arena
                .raw_value(key)
                .to_ascii_lowercase()
                .starts_with(HTML_KEYWORD)
        })
}

fn ends_with_keyword(arena: &Arena, run: &[NodeId]) -> bool {
    run.last()
        .is_some_and(|&id| arena.get(id).is(NodeType::Keyword))
}

fn flush_run(
    arena: &mut Arena,
    container_id: NodeId,
    run: &mut Vec<NodeId>,
    out: &mut Vec<NodeId>,
) {
    let (Some(&first), Some(&last)) = (run.first(), run.last()) else {
        return;
    };
    let html = OrgNode::new(
        NodeType::InlineHtml,
        arena.get(first).start,
        arena.get(last).end,
    );
    let html_id = arena.alloc(html);
    run.iter()
        .for_each(|&id| arena.get_mut(id).parent = Some(html_id));
    arena.get_mut(html_id).children = std::mem::take(run);
    arena.get_mut(html_id).parent = Some(container_id);
    out.push(html_id);
}
