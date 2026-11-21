use orgnote_parser::parser::parser::Parser;
use orgnote_parser::types::{node::NodeId, node_type::NodeType};
use serde_json::{Value, json};

fn parse_json(input: &str) -> Value {
    let mut parser = Parser::new(input);
    while !parser.advance(256) {}
    parser.into_arena().to_json()
}

#[test]
fn property_keyword_sets_root_property() {
    let tree = parse_json("#+PROPERTY: header-args :tangle no\n");
    assert_eq!(tree["properties"], json!({"header-args": ":tangle no"}));
}

#[test]
fn property_keyword_splits_name_from_value() {
    assert_eq!(
        parse_json("#+PROPERTY: NAME VALUE")["properties"],
        json!({"NAME": "VALUE"})
    );
    assert_eq!(
        parse_json("#+property:  name   a  b  ")["properties"],
        json!({"name": "a  b"})
    );
    assert_eq!(
        parse_json("#+PROPERTY: single")["properties"],
        json!({"single": ""})
    );
}

#[test]
fn property_keyword_belongs_to_nearest_headline() {
    let tree = parse_json("* h\n- item\n  #+PROPERTY: a b\n");
    assert_eq!(tree["properties"], Value::Null);
    assert_eq!(tree["children"][0]["properties"], json!({"a": "b"}));
}

#[test]
fn property_keyword_later_value_wins() {
    let tree = parse_json("#+PROPERTY: a 1\n#+PROPERTY: a 2\n");
    assert_eq!(tree["properties"], json!({"a": "2"}));
}

#[test]
fn property_keyword_keeps_name_case_next_to_drawer_keys() {
    let tree = parse_json(
        ":PROPERTIES:\n:ID: drawer\n:END:\n#+PROPERTY: ID keyword\n#+PROPERTY: name a\n#+PROPERTY: NAME b\n",
    );
    assert_eq!(
        tree["properties"],
        json!({"id": "drawer", "ID": "keyword", "name": "a", "NAME": "b"})
    );
}

#[test]
fn property_keyword_without_name_sets_nothing() {
    ["#+PROPERTY:", "#+PROPERTY:   \n", "#+PROPERTIES: a b\n"]
        .into_iter()
        .for_each(|input| assert_eq!(parse_json(input)["properties"], Value::Null, "{input:?}"));
}

#[test]
fn property_keyword_in_block_body_sets_nothing() {
    let tree = parse_json("#+begin_example\n#+PROPERTY: a b\n#+end_example\n");
    assert_eq!(tree["properties"], Value::Null);
}

#[test]
fn property_keyword_in_deep_tree_is_collected() {
    let depth = 2000;
    let mut input = (1..=depth)
        .map(|level| format!("{} h\n", "*".repeat(level)))
        .collect::<String>();
    input.push_str("#+PROPERTY: deep yes\n");
    let mut parser = Parser::new(&input);
    while !parser.advance(256) {}
    let arena = parser.into_arena();
    let deepest = (0..arena.len())
        .map(NodeId)
        .filter(|&id| arena.get(id).is(NodeType::Headline))
        .max_by_key(|&id| arena.get(id).start)
        .expect("headline");
    let properties = arena.get(deepest).properties.clone().unwrap_or_default();
    assert_eq!(properties.get("deep").map(String::as_str), Some("yes"));
}
