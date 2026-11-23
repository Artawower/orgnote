use crate::parser::nesting::{can_parse_block_body, nesting_depth};
use crate::parser::parser::Parser;
use crate::types::{arena::Arena, config::ParserConfig, node::NodeId, node_type::NodeType};

/// Quote, verse and custom blocks (`center`, any unknown name) hold Org
/// content, as in Org and TS; the other blocks keep their body verbatim.
fn has_org_content(node_type: NodeType) -> bool {
    matches!(
        node_type,
        NodeType::QuoteBlock | NodeType::VerseBlock | NodeType::CustomBlock
    )
}

/// Replace the raw text of a just closed block's body with its parsed Org
/// content, without paragraph wrappers (as in TS). Ranges stay absolute. The
/// body shares the nesting budget of the enclosing document: past the cap it
/// stays text, so the tree depth and the recursion stay bounded.
pub fn parse_body(arena: &mut Arena, block_id: NodeId, body_id: NodeId, config: &ParserConfig) {
    let attached = arena.get(block_id).children.contains(&body_id);
    if !attached || !has_org_content(arena.get(block_id).node_type) {
        return;
    }
    if !can_parse_block_body(arena, body_id) {
        return;
    }
    let text = arena.raw_value(body_id);
    let offset = arena.get(body_id).start;
    let base = nesting_depth(arena, body_id);
    let content = Parser::nested(&text, config.clone(), base).into_raw_arena();
    let root = content.root_id();
    let children = content
        .get(root)
        .children
        .iter()
        .map(|&child| graft(arena, &content, child, offset))
        .collect::<Vec<_>>();
    children
        .iter()
        .for_each(|&child| arena.get_mut(child).parent = Some(body_id));
    arena.get_mut(body_id).children = children;
}

/// Copy `node_id` and its subtree from `source` into `target`, shifted by
/// `offset`. Iterative, so deep subtrees cannot overflow the stack.
fn graft(target: &mut Arena, source: &Arena, node_id: NodeId, offset: usize) -> NodeId {
    let top = copy_node(target, source, node_id, offset);
    let mut pending = vec![(node_id, top)];
    while let Some((from, to)) = pending.pop() {
        let original = source.get(from);
        // `children` also lists the title and section; each is copied once.
        let parts = original
            .title
            .iter()
            .chain(original.section.iter())
            .chain(original.children.iter())
            .copied()
            .fold(Vec::<(NodeId, NodeId)>::new(), |mut parts, id| {
                if parts.iter().all(|&(seen, _)| seen != id) {
                    let copied = copy_node(target, source, id, offset);
                    target.get_mut(copied).parent = Some(to);
                    parts.push((id, copied));
                }
                parts
            });
        let copy_of = |id: NodeId| parts.iter().find(|&&(seen, _)| seen == id).map(|&(_, c)| c);
        let title = original.title.and_then(copy_of);
        let section = original.section.and_then(copy_of);
        let children = original
            .children
            .iter()
            .filter_map(|&id| copy_of(id))
            .collect();
        let node = target.get_mut(to);
        node.title = title;
        node.section = section;
        node.children = children;
        pending.extend(parts);
    }
    top
}

/// A detached copy of one node, shifted by `offset`.
fn copy_node(target: &mut Arena, source: &Arena, node_id: NodeId, offset: usize) -> NodeId {
    let mut node = source.get(node_id).clone();
    node.start += offset;
    node.end += offset;
    node.parent = None;
    node.title = None;
    node.section = None;
    node.children = Vec::new();
    target.alloc(node)
}
