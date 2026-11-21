use insta::assert_snapshot;
use orgnote_parser::types::{arena::Arena, node::OrgNode, node_type::NodeType};

#[test]
fn empty_root_sexp() {
    let arena = Arena::new();
    assert_snapshot!(arena.to_sexp(), @"(root [0-0])");
}

#[test]
fn single_text_node_sexp() {
    let mut arena = Arena::new();
    let text = OrgNode::new_with_value(NodeType::Text, 0, 5, "Hello".to_string());
    let text_id = arena.alloc(text);
    arena.append_child(arena.root_id(), text_id);
    assert_snapshot!(arena.to_sexp(), @r#"(root [0-0] (text [0-5] "Hello"))"#);
}

#[test]
fn headline_title_section_sexp() {
    let mut arena = Arena::new();

    let mut headline = OrgNode::new(NodeType::Headline, 0, 20);
    headline.level = Some(1);
    let headline_id = arena.alloc(headline);

    let title_id = arena.alloc(OrgNode::new(NodeType::Title, 0, 8));
    let text_id = arena.alloc(OrgNode::new_with_value(
        NodeType::Text,
        2,
        7,
        "Hello".to_string(),
    ));
    arena.append_child(title_id, text_id);

    let section_id = arena.alloc(OrgNode::new(NodeType::Section, 8, 20));

    arena.append_child(arena.root_id(), headline_id);
    arena.get_mut(headline_id).title = Some(title_id);
    arena.get_mut(headline_id).section = Some(section_id);
    arena.append_child(headline_id, title_id);
    arena.append_child(headline_id, section_id);

    assert_snapshot!(arena.to_sexp());
}
