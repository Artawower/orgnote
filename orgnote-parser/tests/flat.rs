use orgnote_parser::meta;
use orgnote_parser::parser::parser::Parser;
use orgnote_parser::tools::flat::{
    FlatTree, NO_PARENT, SLOT_CHILD, SLOT_SECTION, SLOT_TITLE, flatten,
};
use orgnote_parser::tools::position::PositionMap;

fn flat(input: &str, with_meta: bool) -> FlatTree {
    let mut parser = Parser::new(input);
    while !parser.advance(256) {}
    let mut arena = parser.into_arena();
    if with_meta {
        meta::with_meta_info(&mut arena);
    }
    flatten(&arena, &PositionMap::from_text(input))
}

fn type_at(tree: &FlatTree, index: usize) -> &str {
    &tree.type_names[tree.types[index] as usize]
}

#[test]
fn flatten_lists_a_node_then_title_section_and_children() {
    let tree = flat("* a\nb\n", false);
    let order = (0..tree.types.len())
        .map(|index| type_at(&tree, index))
        .collect::<Vec<_>>();
    assert_eq!(
        order,
        [
            "root",
            "headline",
            "title",
            "operator",
            "text",
            "newLine",
            "section",
            "paragraph",
            "text",
            "newLine"
        ]
    );
    assert_eq!(tree.parents[..3], [NO_PARENT, 0, 1]);
    assert_eq!(tree.slots[1..3], [SLOT_CHILD, SLOT_TITLE]);
    assert_eq!(tree.slots[6], SLOT_SECTION);
}

#[test]
fn flatten_parents_always_precede_their_nodes() {
    let tree = flat("* a\n** b\n- x\n  - y\n| c |\n", false);
    let all_before = tree
        .parents
        .iter()
        .enumerate()
        .skip(1)
        .all(|(index, &parent)| parent >= 0 && (parent as usize) < index);
    assert!(all_before);
}

#[test]
fn flatten_uses_utf16_ranges_and_keeps_values() {
    let input = "😀 a\n";
    let tree = flat(input, false);
    assert_eq!(tree.ends[0] as usize, input.encode_utf16().count());
    let text = (0..tree.types.len())
        .find(|&index| type_at(&tree, index) == "text")
        .expect("text node");
    assert_eq!(tree.value(text).as_deref(), Some("😀 a"));
    assert_eq!((tree.starts[text], tree.ends[text]), (0, 4));
}

#[test]
fn flatten_puts_rare_fields_in_extras_and_root_meta_apart() {
    let tree = flat(
        "#+TITLE: t\n* TODO a\n- [X] b\n[[https://example.invalid][x]]\n",
        true,
    );
    let meta: serde_json::Value =
        serde_json::from_str(tree.meta.as_deref().expect("root meta")).expect("meta json");
    assert_eq!(meta["title"], "t");
    let headline = tree
        .types
        .iter()
        .position(|&t| tree.type_names[t as usize] == "headline");
    let headline = headline.expect("headline");
    assert_eq!(tree.extra(headline).expect("headline extra")["level"], 1);
    let link = (0..tree.types.len()).find(|&index| type_at(&tree, index) == "link");
    assert_eq!(
        tree.extra(link.expect("link")).expect("link extra")["meta"]["linkType"],
        "network"
    );
    let checked = (0..tree.types.len())
        .filter_map(|index| tree.extra(index))
        .any(|extra| extra["checked"] == true);
    assert!(checked);
}

#[test]
fn flatten_without_meta_has_no_root_meta() {
    let tree = flat("#+TITLE: t\n", false);
    assert!(tree.meta.is_none());
    assert!(tree.extra(0).is_none_or(|root| root.get("meta").is_none()));
}

#[test]
fn flatten_exports_each_heading_with_utf16_positions_and_keeps_the_headings_key() {
    let tree = flat("😀\n* TODO a\nSCHEDULED: <2026-01-01 Thu>\n* b\n", true);
    let meta: serde_json::Value =
        serde_json::from_str(tree.meta.as_deref().expect("root meta")).expect("meta json");
    assert_eq!(meta["headings"], serde_json::json!([]));
    let headings: Vec<serde_json::Value> = (0..tree.headings.ends.len())
        .filter_map(|index| tree.headings.get(index))
        .map(|json| serde_json::from_str(&json).expect("heading json"))
        .collect();
    assert_eq!(headings.len(), 2);
    assert_eq!(headings[0]["title"], "a");
    assert_eq!(headings[0]["start"], 3);
    assert_eq!(headings[1]["title"], "b");
}
