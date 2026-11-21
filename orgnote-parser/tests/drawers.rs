#[path = "common/tree.rs"]
mod tree;

use orgnote_parser::{meta, parser::parser::Parser};
use serde_json::{Value, json};
use tree::{leaves, shape};

fn parse_json(input: &str) -> Value {
    let mut parser = Parser::new(input);
    while !parser.advance(256) {}
    let mut arena = parser.into_arena();
    meta::with_meta_info(&mut arena);
    let mut tree = arena.to_json();
    tree["meta"] = serde_json::to_value(&arena.meta).unwrap();
    tree
}

fn assert_lossless(input: &str) {
    assert_eq!(
        leaves(&parse_json(input)),
        input,
        "source lost for {input:?}"
    );
}

#[test]
fn property_drawer_keeps_markers_and_entries_as_property_nodes() {
    let input = ":PROPERTIES:\n:ID: abc\n:END:\n";
    assert_eq!(
        shape(&parse_json(input)),
        r#"root[0-28](propertyDrawer[0-27](property[0-12](text[0-12]":PROPERTIES:") newLine[12-13]"\n" property[13-21](text[13-18]":ID: " text[18-21]"abc") newLine[21-22]"\n" property[22-27](text[22-27]":END:")) newLine[27-28]"\n")"#
    );
    assert_lossless(input);
}

#[test]
fn property_drawer_sets_trimmed_owner_properties() {
    let tree = parse_json("* H\n:PROPERTIES:\n:ID:   abc  \n:END:\n");
    assert_eq!(tree["children"][0]["properties"], json!({ "id": "abc" }));
    assert_eq!(tree["meta"]["id"], "abc");
    assert_eq!(
        parse_json(":PROPERTIES:\n:ID: abc\n:END:\n")["properties"],
        json!({ "id": "abc" })
    );
}

#[test]
fn indented_property_drawer_includes_indents_and_sets_id() {
    let input = "* H\n  :PROPERTIES:\n  :ID: abc\n  :END:\n";
    let tree = parse_json(input);
    assert_eq!(
        shape(&tree),
        r#"root[0-38](headline[0-38](title[0-4](operator[0-2]"* " text[2-3]"H" newLine[3-4]"\n") section[4-38](propertyDrawer[4-37](indent[4-6]"  " property[6-18](text[6-18]":PROPERTIES:") newLine[18-19]"\n" indent[19-21]"  " property[21-29](text[21-26]":ID: " text[26-29]"abc") newLine[29-30]"\n" indent[30-32]"  " property[32-37](text[32-37]":END:")) newLine[37-38]"\n")))"#
    );
    assert_eq!(tree["meta"]["id"], "abc");
    assert_lossless(input);
}

#[test]
fn logbook_markers_are_properties_and_clock_keeps_dates() {
    let input =
        "* H\n:LOGBOOK:\nCLOCK: [2026-11-12 Thu 10:00]--[2026-11-12 Thu 11:00] =>  1:00\n:END:\n";
    let tree = parse_json(input);
    let section = &tree["children"][0]["section"]["children"];
    assert_eq!(section[0]["type"], "property");
    assert_eq!(section[2]["type"], "clock");
    assert_eq!(section[4]["type"], "property");
    let clock = &tree["meta"]["headings"][0]["clocks"][0];
    assert_eq!(clock["date"], "2026-11-12T10:00");
    assert_eq!(clock["to"], "2026-11-12T11:00");
    assert_lossless(input);
}

#[test]
fn unterminated_property_drawer_has_no_wrapper_or_id() {
    let input = ":PROPERTIES:\n:ID: abc";
    let tree = parse_json(input);
    assert_eq!(
        shape(&tree),
        r#"root[0-21](property[0-12](text[0-12]":PROPERTIES:") newLine[12-13]"\n" property[13-21](text[13-18]":ID: " text[18-21]"abc"))"#
    );
    assert!(tree["meta"]["id"].is_null());
    assert_lossless(input);
}

#[test]
fn property_drawer_does_not_span_headlines() {
    let input = ":PROPERTIES:\n:ID: abc\n* H\n:END:\n";
    let tree = parse_json(input);
    assert_eq!(tree["children"][0]["type"], "property");
    assert!(tree["meta"]["id"].is_null());
    assert_lossless(input);
}

#[test]
fn colon_name_lines_outside_drawers_are_properties() {
    assert_eq!(
        shape(&parse_json(":FOO: bar\n")),
        r#"root[0-10](property[0-9](text[0-6]":FOO: " text[6-9]"bar") newLine[9-10]"\n")"#
    );
    assert_eq!(
        shape(&parse_json(":END:\n")),
        r#"root[0-6](property[0-5](text[0-5]":END:") newLine[5-6]"\n")"#
    );
}

#[test]
fn property_lines_in_list_items_are_not_wrapped() {
    let input = "- item\n  :PROPERTIES:\n  :ID: x\n  :END:\n";
    let tree = parse_json(input);
    let section = &tree["children"][0]["children"][0]["section"]["children"];
    let types = section
        .as_array()
        .into_iter()
        .flatten()
        .map(|node| node["type"].as_str().unwrap_or_default())
        .collect::<Vec<_>>();
    assert_eq!(
        types,
        [
            "indent", "property", "newLine", "indent", "property", "newLine", "indent", "property",
            "newLine"
        ]
    );
    assert_lossless(input);
}

#[test]
fn drawer_bodies_parse_as_regular_content() {
    let input = "text\n:LOGBOOK:\n- note *b*\n:END:\n";
    let types = parse_json(input)["children"]
        .as_array()
        .into_iter()
        .flatten()
        .map(|node| node["type"].as_str().unwrap_or_default().to_string())
        .collect::<Vec<_>>();
    assert_eq!(
        types,
        [
            "paragraph",
            "newLine",
            "property",
            "newLine",
            "list",
            "property",
            "newLine"
        ]
    );
    assert_lossless(input);
}

#[test]
fn property_names_may_contain_underscores_and_dashes() {
    let tree = parse_json("* H\n:PROPERTIES:\n:CUSTOM_ID: c-1\n:header-args: :tangle no\n:END:\n");
    assert_eq!(
        tree["children"][0]["properties"],
        json!({ "custom_id": "c-1", "header-args": ":tangle no" })
    );
    assert_eq!(tree["meta"]["custom_id"], "c-1");
}

#[test]
fn crlf_markers_carry_no_property_value() {
    let input = ":PROPERTIES:\r\n:ID: abc\r\n:END:\r\n";
    let tree = parse_json(input);
    assert_eq!(tree["properties"], json!({ "id": "abc" }));
    assert_eq!(tree["meta"], json!({ "id": "abc" }));
    assert_lossless(input);
}

#[test]
fn property_drawer_after_body_text_is_not_wrapped() {
    let input = "* H\nBody text\n:PROPERTIES:\n:ID: wrong\n:END:\n";
    let tree = parse_json(input);
    assert!(tree["children"][0]["properties"].is_null());
    assert!(tree["meta"]["id"].is_null());
    assert_lossless(input);
}

#[test]
fn property_drawer_after_planning_is_wrapped() {
    let tree = parse_json("* H\nSCHEDULED: <2026-11-12 Thu>\n:PROPERTIES:\n:ID: abc\n:END:\n");
    assert_eq!(tree["children"][0]["properties"], json!({ "id": "abc" }));
}
