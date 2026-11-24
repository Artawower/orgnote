use orgnote_parser::types::arena::Arena;
use orgnote_parser::{OrgParser, diff, meta, parser::parser::Parser};

fn make_arena(input: &str) -> Arena {
    let mut p = Parser::new(input);
    while !p.advance(256) {}
    p.into_arena()
}

#[test]
fn wasm_parser_distinguishes_partial_finish_from_document_completion() {
    let mut parser = OrgParser::new("first second\nthird\n");
    parser.stop_at(5);

    assert!(parser.advance());
    assert!(parser.is_finished());
    assert!(!parser.is_done());

    parser.clear_stop_at();
    while !parser.advance() {}

    assert!(parser.is_finished());
    assert!(parser.is_done());
}

// ── JSON shape ────────────────────────────────────────────────────────────────

#[test]
fn json_shape_root_has_type_start_end_children() {
    let arena = make_arena("* H\nsome text");
    let json = arena.to_json();
    assert_eq!(json["type"], "root");
    assert!(json["start"].is_number());
    assert!(json["end"].is_number());
    assert!(json["children"].is_array());
}

#[test]
fn json_shape_headline_has_level_title_section() {
    let arena = make_arena("* H\ntext");
    let json = arena.to_json();
    let headline = &json["children"][0];
    assert_eq!(headline["type"], "headline");
    assert_eq!(headline["level"], 1);
    assert!(headline["title"].is_object(), "headline must have title");
    assert!(
        headline["section"].is_object(),
        "headline must have section"
    );
}

#[test]
fn json_shape_src_block_has_language_property() {
    let arena = make_arena("#+begin_src python\ncode\n#+end_src");
    let json = arena.to_json();
    // src block is wrapped in a paragraph? No — blocks are structural
    let block = find_node_by_type(&json, "srcBlock").expect("srcBlock not found");
    assert_eq!(block["properties"]["language"], "python");
}

#[test]
fn json_shape_checkbox_has_checked() {
    let arena = make_arena("[x]");
    let json = arena.to_json();
    let cb = find_node_by_type(&json, "checkbox").expect("checkbox not found");
    assert_eq!(cb["checked"], true);
}

#[test]
fn json_shape_list_has_ordered_false() {
    let arena = make_arena("- item");
    let json = arena.to_json();
    let list = find_node_by_type(&json, "list").expect("list not found");
    assert_eq!(list["ordered"], false);
}

#[test]
fn json_shape_ordered_list() {
    let arena = make_arena("1. item");
    let json = arena.to_json();
    let list = find_node_by_type(&json, "list").expect("list not found");
    assert_eq!(list["ordered"], true);
}

// ── diff ─────────────────────────────────────────────────────────────────────

#[test]
fn diff_identical_texts_empty() {
    let text = "* H\nsome text";
    let result = diff::get_diff(text, text);
    assert!(result.is_empty(), "identical texts → no diff");
}

#[test]
fn diff_empty_vs_empty() {
    let result = diff::get_diff("", "");
    assert!(result.is_empty());
}

#[test]
fn diff_added_content() {
    let result = diff::get_diff("* New Headline", "");
    assert!(!result.is_empty());
}

#[test]
fn diff_changed_text_value() {
    let result = diff::get_diff("hello world", "hello rust");
    assert!(!result.is_empty());
}

#[test]
fn diff_result_has_type_start_end() {
    let result = diff::get_diff("* H", "");
    assert!(!result.is_empty());
    let entry = &result[0];
    assert!(!entry.node_type.is_empty());
    assert!(entry.end >= entry.start);
}

#[test]
fn diff_public_ranges_use_utf16_code_units() {
    let result = diff::get_diff_utf16("Ж changed", "Ж original");
    let document_length = "Ж changed".encode_utf16().count();

    assert!(result.iter().all(|entry| entry.end <= document_length));
}

// ── meta integration ──────────────────────────────────────────────────────────

#[test]
fn meta_via_arena_method() {
    let mut arena = make_arena("#+title: My Note\n#+id: abc");
    meta::with_meta_info(&mut arena);
    assert_eq!(arena.meta.title.as_deref(), Some("My Note"));
    assert_eq!(arena.meta.id.as_deref(), Some("abc"));
}

#[test]
fn meta_json_shape_camel_case() {
    let mut arena = make_arena("#+filetags: :a:b:");
    meta::with_meta_info(&mut arena);
    let json = serde_json::to_value(&arena.meta).unwrap();
    assert!(
        json.get("fileTags").is_some(),
        "fileTags must use camelCase"
    );
    let tags = json["fileTags"].as_array().unwrap();
    assert_eq!(tags.len(), 2);
}

#[test]
fn meta_is_attached_to_the_serialized_root() {
    let mut arena = make_arena("#+title: My Note");
    meta::with_meta_info(&mut arena);

    let json = arena.to_json();

    assert_eq!(json["meta"]["title"], "My Note");
}

#[test]
fn json_positions_use_utf16_code_units() {
    let input = "Ж 😀";
    let arena = make_arena(input);

    let json = arena.to_json_utf16(input);
    let paragraph = &json["children"][0];

    assert_eq!(json["end"], 4);
    assert_eq!(paragraph["end"], 4);
}

// ── helpers ───────────────────────────────────────────────────────────────────

fn find_node_by_type<'a>(
    node: &'a serde_json::Value,
    target: &str,
) -> Option<&'a serde_json::Value> {
    if node.get("type").and_then(|t| t.as_str()) == Some(target) {
        return Some(node);
    }
    for field in ["children", "title", "section"] {
        if let Some(child) = node.get(field) {
            if let Some(arr) = child.as_array() {
                for item in arr {
                    if let Some(found) = find_node_by_type(item, target) {
                        return Some(found);
                    }
                }
            } else if let Some(found) = child
                .is_object()
                .then(|| find_node_by_type(child, target))
                .flatten()
            {
                return Some(found);
            }
        }
    }
    None
}

// ── diff correctness regression tests ────────────────────────────────────

#[test]
fn diff_node_type_change_detected() {
    // Bold → italic: same length/value, only node_type differs — must report change.
    // Use equal-length texts so the paragraph boundaries stay identical and we
    // recurse into children where the type difference is visible.
    let result = diff::get_diff("/same text/\n", "*same text*\n");
    assert!(!result.is_empty(), "type change must be detected");
    assert!(
        result
            .iter()
            .any(|e| e.node_type == "italic" || e.node_type == "bold"),
        "changed markup node must appear in diff: {:?}",
        result
    );
}

#[test]
fn diff_headline_level_change_detected() {
    // * H → ** H: level changes, value same
    let result = diff::get_diff("** Changed\n", "* Changed\n");
    assert!(!result.is_empty(), "headline level change must be detected");
    assert!(
        result.iter().any(|e| e.node_type == "headline"),
        "headline must appear in diff: {:?}",
        result
    );
}

#[test]
fn diff_checkbox_state_change_detected() {
    // [x] → [ ]: checked changes
    let result = diff::get_diff("- [ ] todo\n", "- [x] done\n");
    assert!(
        !result.is_empty(),
        "checkbox change must be detected: {:?}",
        result
    );
}

#[test]
fn diff_node_shrink_detected() {
    // Node end decreases — the old `end < new_end` check missed this
    let result = diff::get_diff("short\n", "longer text here\n");
    assert!(!result.is_empty(), "node shrink must be detected");
}

#[test]
fn diff_identical_structured_docs_empty() {
    let doc = "* Title\n\nParagraph text.\n\n** Sub\n- item 1\n- item 2\n";
    let result = diff::get_diff(doc, doc);
    assert!(
        result.is_empty(),
        "identical docs must produce empty diff: {:?}",
        result
    );
}

#[test]
fn plain_children_exclude_title_and_section() {
    let arena = make_arena("* Task\nbody\n");
    let headline = arena.root().children[0];
    let node = arena.get(headline);
    let plain = arena.plain_children(headline).collect::<Vec<_>>();
    assert!(node.title.is_some_and(|title| !plain.contains(&title)));
    assert!(
        node.section
            .is_some_and(|section| !plain.contains(&section))
    );
}
