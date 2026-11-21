use orgnote_parser::parser::parser::Parser;
use serde_json::Value;

fn paragraph_ranges(input: &str) -> Vec<(u64, u64)> {
    let mut parser = Parser::new(input);
    while !parser.advance(256) {}
    let mut ranges = Vec::new();
    collect_paragraphs(&parser.into_arena().to_json(), &mut ranges);
    ranges
}

fn collect_paragraphs(node: &Value, ranges: &mut Vec<(u64, u64)>) {
    if node["type"] == "paragraph" {
        ranges.push((
            node["start"].as_u64().unwrap_or_default(),
            node["end"].as_u64().unwrap_or_default(),
        ));
    }
    let children = node["children"].as_array().into_iter().flatten();
    [&node["title"], &node["section"]]
        .into_iter()
        .chain(children)
        .filter(|child| child.is_object())
        .for_each(|child| collect_paragraphs(child, ranges));
}

#[test]
fn whitespace_only_line_ends_paragraph() {
    assert_eq!(paragraph_ranges("first\n \nsecond\n"), [(0, 5), (8, 14)]);
    assert_eq!(paragraph_ranges("first\n\t\nsecond\n"), [(0, 5), (8, 14)]);
}

#[test]
fn single_newline_continues_paragraph() {
    assert_eq!(paragraph_ranges("first\nsecond\n"), [(0, 12)]);
    assert_eq!(paragraph_ranges("first\n  second\n"), [(0, 14)]);
}

#[test]
fn paragraph_after_structural_node_starts_at_its_content() {
    assert_eq!(
        paragraph_ranges("#+begin_src js\nx\n#+end_src\ntext\n"),
        [(27, 31)]
    );
    assert_eq!(paragraph_ranges(":LOGBOOK:\nsome log\n:END:\n"), [(10, 18)]);
}

#[test]
fn indented_paragraph_starts_at_its_indent() {
    assert_eq!(paragraph_ranges("first\n\n  second\n"), [(0, 5), (7, 15)]);
}

#[test]
fn inline_html_ends_paragraph() {
    assert_eq!(
        paragraph_ranges("before\n#+html: <b>x</b>\nafter\n"),
        [(0, 6), (24, 29)]
    );
    assert_eq!(
        paragraph_ranges("* h\nbefore\n#+html: <b>x</b>\nafter\n"),
        [(4, 10), (28, 33)]
    );
    assert_eq!(paragraph_ranges("before\n#+html: <b>x</b>"), [(0, 6)]);
}
