use orgnote_parser::{
    tools::json::serialize,
    types::{arena::Arena, node::OrgNode, node_type::NodeType},
};
use serde_json::json;

#[test]
fn headline_title_serializes_outside_children() {
    let mut arena = Arena::new();
    let mut headline = OrgNode::new(NodeType::Headline, 0, 7);
    headline.level = Some(1);
    let headline_id = arena.alloc(headline);
    let title_id = arena.alloc(OrgNode::new(NodeType::Title, 2, 7));

    arena.append_child(arena.root_id(), headline_id);
    arena.append_child(headline_id, title_id);
    arena.get_mut(headline_id).title = Some(title_id);

    assert_eq!(
        serialize(&arena),
        json!({
            "type": "root",
            "start": 0,
            "end": 0,
            "children": [{
                "type": "headline",
                "start": 0,
                "end": 7,
                "level": 1,
                "title": {
                    "type": "title",
                    "start": 2,
                    "end": 7
                }
            }]
        })
    );
}
