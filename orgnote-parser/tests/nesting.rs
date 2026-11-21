#[path = "common/tree.rs"]
mod tree;

use orgnote_parser::parser::nesting::MAX_NESTING_DEPTH;
use orgnote_parser::parser::parser::Parser;
use orgnote_parser::{meta, types::arena::Arena};
use serde_json::Value;
use tree::{leaves, nested, shape};

fn parse_arena(input: &str) -> Arena {
    let mut parser = Parser::new(input);
    while !parser.advance(4096) {}
    parser.into_arena()
}

fn nested_headlines(count: usize) -> String {
    (1..=count)
        .map(|level| format!("{} h\n", "*".repeat(level)))
        .collect()
}

fn nested_list(count: usize) -> String {
    (0..count)
        .map(|level| format!("{}- x\n", " ".repeat(level * 2)))
        .collect()
}

fn depth(node: &Value) -> usize {
    1 + nested(node).into_iter().map(depth).max().unwrap_or(0)
}

fn headline_levels_in(section: &Value) -> Vec<u64> {
    section["children"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|child| child["type"] == "headline")
        .map(|child| child["level"].as_u64().unwrap_or_default())
        .collect()
}

#[test]
fn nesting_headlines_past_the_cap_become_siblings() {
    let tree = parse_arena(&nested_headlines(MAX_NESTING_DEPTH + 2)).to_json();
    let mut parent = &tree["children"][0];
    (3..MAX_NESTING_DEPTH).for_each(|_| {
        parent = parent["section"]["children"]
            .as_array()
            .and_then(|children| children.iter().find(|child| child["type"] == "headline"))
            .expect("nested headline")
    });
    let cap = MAX_NESTING_DEPTH as u64 - 1;
    assert_eq!(
        headline_levels_in(&parent["section"]),
        [cap, cap + 1, cap + 2, cap + 3]
    );
}

#[test]
fn nesting_list_items_past_the_cap_join_the_deepest_list() {
    let input = nested_list(MAX_NESTING_DEPTH + 3);
    let tree = parse_arena(&input).to_json();
    let list_depth = depth(&tree);
    assert!(
        list_depth <= MAX_NESTING_DEPTH * 3 + 4,
        "depth {list_depth}"
    );
    assert_eq!(leaves(&tree), input);
}

#[test]
fn nesting_deep_documents_keep_text_and_metadata() {
    let input = format!("{}{}", nested_headlines(1000), nested_list(1000));
    let mut arena = parse_arena(&input);
    meta::with_meta_info(&mut arena);
    let headings = arena.meta.headings.as_ref().map_or(0, Vec::len);
    let tree = arena.to_json();
    assert_eq!(headings, 1000);
    assert!(depth(&tree) <= MAX_NESTING_DEPTH * 3 + 4);
    assert_eq!(leaves(&tree), input);
}

#[test]
fn nesting_shallow_documents_are_unchanged() {
    let tree = parse_arena("* a\n** b\n- x\n  - y\n").to_json();
    let expected = concat!(
        r#"root[0-19](headline[0-19](title[0-4](operator[0-2]"* " text[2-3]"a" newLine[3-4]"\n") "#,
        r#"section[4-19](headline[4-19](title[4-9](operator[4-7]"** " text[7-8]"b" newLine[8-9]"\n") "#,
        r#"section[9-19](list[9-19](listItem[9-19](title[9-13](operator[9-11]"- " text[11-12]"x" newLine[12-13]"\n") "#,
        r#"section[13-19](list[13-19](listItem[13-19](title[13-19](indent[13-15]"  " operator[15-17]"- " "#,
        r#"text[17-18]"y" newLine[18-19]"\n")))))))))))"#,
    );
    assert_eq!(shape(&tree), expected);
}

/// Most headlines and lists on any root-to-leaf path.
fn container_depth(node: &Value) -> usize {
    let own = usize::from(node["type"] == "headline" || node["type"] == "list");
    own + nested(node)
        .into_iter()
        .map(container_depth)
        .max()
        .unwrap_or(0)
}

#[test]
fn nesting_counts_headlines_and_lists_together() {
    [
        format!("{}- x\n  - y\n", nested_headlines(MAX_NESTING_DEPTH + 2)),
        format!("{}{}", nested_headlines(40), nested_list(MAX_NESTING_DEPTH)),
        nested_list(MAX_NESTING_DEPTH + 5),
    ]
    .iter()
    .for_each(|input| {
        let tree = parse_arena(input).to_json();
        assert_eq!(
            container_depth(&tree),
            MAX_NESTING_DEPTH,
            "{} bytes",
            input.len()
        );
        assert_eq!(leaves(&tree), *input);
    });
}
