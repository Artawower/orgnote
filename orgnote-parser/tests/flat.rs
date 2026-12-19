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

fn column_items(column: &orgnote_parser::tools::flat::TextColumn) -> Vec<Option<String>> {
    (0..column.ends.len())
        .map(|index| column.get(index))
        .collect()
}

fn root_meta(tree: &FlatTree) -> Option<serde_json::Value> {
    let mut meta: serde_json::Value = serde_json::from_str(tree.meta.as_deref()?).ok()?;
    if meta["headings"].is_array() {
        meta["headings"] = column_items(&tree.headings)
            .into_iter()
            .flatten()
            .map(|json| serde_json::from_str::<serde_json::Value>(&json).expect("heading json"))
            .collect();
    }
    Some(meta)
}

fn flat_node(
    tree: &FlatTree,
    index: usize,
    value: Option<String>,
    extra: Option<String>,
) -> serde_json::Value {
    let mut node = serde_json::json!({
        "type": type_at(tree, index),
        "start": tree.starts[index],
        "end": tree.ends[index],
    });
    if let Some(value) = value {
        node["value"] = value.into();
    }
    let extra: serde_json::Map<String, serde_json::Value> = extra
        .map(|json| serde_json::from_str(&json).expect("extra json"))
        .unwrap_or_default();
    extra.into_iter().for_each(|(key, field)| node[key] = field);
    node
}

fn rebuild(tree: &FlatTree) -> serde_json::Value {
    let values = column_items(&tree.values);
    let extras = column_items(&tree.extras);
    let mut nodes: Vec<serde_json::Value> = (0..tree.types.len())
        .map(|index| flat_node(tree, index, values[index].clone(), extras[index].clone()))
        .collect();
    if let Some(meta) = root_meta(tree) {
        nodes[0]["meta"] = meta;
    }
    for index in (1..nodes.len()).rev() {
        let node = nodes[index].take();
        let parent = &mut nodes[tree.parents[index] as usize];
        match tree.slots[index] {
            SLOT_TITLE => parent["title"] = node,
            SLOT_SECTION => parent["section"] = node,
            _ => {
                let children = parent
                    .as_object_mut()
                    .expect("node object")
                    .entry("children")
                    .or_insert_with(|| serde_json::json!([]));
                children.as_array_mut().expect("children").insert(0, node);
            }
        }
    }
    nodes.swap_remove(0)
}

#[test]
fn flatten_rebuilds_into_the_json_tree_for_every_corpus_input() {
    let corpus: Vec<serde_json::Value> =
        serde_json::from_str(include_str!("fixtures/corpus.json")).expect("corpus is JSON");
    for entry in corpus {
        let text = entry["text"].as_str().expect("corpus text");
        let mut parser = Parser::new(text);
        while !parser.advance(256) {}
        let mut arena = parser.into_arena();
        meta::with_meta_info(&mut arena);
        let tree = flatten(&arena, &PositionMap::from_text(text));
        assert_eq!(rebuild(&tree), arena.to_json_utf16(text), "input: {text:?}");
    }
}
