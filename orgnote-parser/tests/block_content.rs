use orgnote_parser::parser::nesting::MAX_NESTING_DEPTH;
use orgnote_parser::parser::parser::Parser;
use orgnote_parser::types::{arena::Arena, node::NodeId, node_type::NodeType};

fn parse_arena(input: &str) -> Arena {
    let mut p = Parser::new(input);
    while !p.advance(256) {}
    p.into_arena()
}

fn parse(input: &str) -> String {
    parse_arena(input).to_sexp()
}

/// The text of a node: its value, or its title, section and other children.
fn source_text(arena: &Arena, id: NodeId) -> String {
    let node = arena.get(id);
    let parts = node
        .title
        .iter()
        .chain(node.section.iter())
        .copied()
        .chain(arena.plain_children(id))
        .collect::<Vec<_>>();
    if parts.is_empty() {
        return node.value.clone().unwrap_or_default();
    }
    parts.iter().map(|&part| source_text(arena, part)).collect()
}

fn body_types(input: &str) -> Vec<NodeType> {
    let arena = parse_arena(input);
    let body = (0..arena.len())
        .map(NodeId)
        .find(|&id| arena.get(id).is(NodeType::BlockBody))
        .expect("block body");
    arena
        .get(body)
        .children
        .iter()
        .map(|&id| arena.get(id).node_type)
        .collect()
}

#[test]
fn quote_block_parses_inline_markup_and_links() {
    insta::assert_snapshot!(parse(
        "#+BEGIN_QUOTE\nhello *bold* [[https://example.com][x]]\nline two\n#+END_QUOTE\n"
    ));
}

#[test]
fn quote_block_parses_lists_and_blank_lines() {
    insta::assert_snapshot!(parse(
        "#+begin_quote\n- item *b*\n\npara /i/\n#+end_quote\n"
    ));
}

#[test]
fn verse_block_parses_inline_markup() {
    assert_eq!(
        body_types("#+BEGIN_VERSE\nhello *bold*\n#+END_VERSE\n"),
        [NodeType::Text, NodeType::Bold]
    );
}

#[test]
fn center_and_unknown_blocks_parse_inline_markup() {
    let expected = [NodeType::Text, NodeType::Bold];
    assert_eq!(
        body_types("#+BEGIN_CENTER\nhi *b*\n#+END_CENTER\n"),
        expected
    );
    assert_eq!(body_types("#+begin_foo\nhi *b*\n#+end_foo\n"), expected);
}

#[test]
fn verbatim_blocks_keep_raw_text() {
    let raw = [NodeType::Text];
    assert_eq!(body_types("#+begin_example\nhi *b*\n#+end_example\n"), raw);
    assert_eq!(body_types("#+begin_src org\nhi *b*\n#+end_src\n"), raw);
    assert_eq!(body_types("#+begin_comment\nhi *b*\n#+end_comment\n"), raw);
    assert_eq!(
        body_types("#+begin_export html\nhi *b*\n#+end_export\n"),
        raw
    );
}

#[test]
fn quote_block_body_has_no_paragraph_wrapper() {
    assert_eq!(
        body_types("#+begin_quote\nplain\n#+end_quote\n"),
        [NodeType::Text]
    );
}

#[test]
fn quote_block_keeps_source_text_and_ranges() {
    let input = "Intro\n#+begin_quote\nsee *b* and ~code~\n#+end_quote\nafter\n";
    let arena = parse_arena(input);
    assert_eq!(source_text(&arena, arena.root_id()), input);
    let bold = (0..arena.len())
        .map(NodeId)
        .find(|&id| arena.get(id).is(NodeType::Bold))
        .expect("bold");
    let node = arena.get(bold);
    assert_eq!(&input[node.start..node.end], "*b*");
}

#[test]
fn blocks_nested_in_a_quote_parse_their_content() {
    insta::assert_snapshot!(parse(
        "#+begin_quote\nout\n#+begin_verse\nin *b*\n#+end_verse\n#+end_quote\n"
    ));
}

#[test]
fn a_quote_block_closes_at_its_first_end_line() {
    insta::assert_snapshot!(parse(
        "#+begin_quote\nout\n#+begin_quote\nin\n#+end_quote\n#+end_quote\n"
    ));
}

#[test]
fn deeply_nested_blocks_stop_parsing_past_the_cap() {
    let depth = MAX_NESTING_DEPTH + 20;
    let opening = (0..depth).map(|level| format!("#+begin_b{level}\n"));
    let closing = (0..depth).rev().map(|level| format!("#+end_b{level}\n"));
    let input = format!(
        "{}*b*\n{}",
        opening.collect::<String>(),
        closing.collect::<String>()
    );
    let arena = parse_arena(&input);
    assert_eq!(source_text(&arena, arena.root_id()), input);
    let bodies = (0..arena.len())
        .map(NodeId)
        .filter(|&id| arena.get(id).is(NodeType::BlockBody))
        .count();
    assert_eq!(bodies, MAX_NESTING_DEPTH);
    let bold = (0..arena.len()).any(|id| arena.get(NodeId(id)).is(NodeType::Bold));
    assert!(!bold, "content past the cap stays text");
}

#[test]
fn unclosed_quote_block_is_ordinary_content() {
    insta::assert_snapshot!(parse("#+begin_quote\nhello *b*\n"));
}

#[test]
fn block_body_lines_starting_with_stars_do_not_close_the_block() {
    let input = "#+begin_src python\n**kwargs\n*/\n#+end_src\n";
    assert_eq!(body_types(input), [NodeType::Text]);
    let input = "#+begin_quote\n*b* first\n#+end_quote\n";
    assert_eq!(body_types(input), [NodeType::Bold, NodeType::Text]);
}

#[test]
fn a_headline_still_ends_an_unclosed_block() {
    insta::assert_snapshot!(parse("#+begin_src\ncode\n* Head\n#+end_src\n"));
}

/// `layers` levels of 100 nested list items, each deepest item holding a
/// custom block (named per layer: a block closes at its first `#+end_` line)
/// with the next layer inside. Body lines belong to the block, so each layer
/// starts again at column 0.
fn lists_around_blocks(layers: usize, indent: usize) -> String {
    let items = (0..100)
        .map(|level| format!("{}- x\n", " ".repeat(indent + 2 * level)))
        .collect::<String>();
    if layers <= 1 {
        return items;
    }
    let block_indent = " ".repeat(indent + 200);
    let inner = lists_around_blocks(layers - 1, 0);
    format!(
        "{items}{block_indent}#+begin_layer{layers}\n{inner}{block_indent}#+end_layer{layers}\n"
    )
}

fn max_nesting_levels(arena: &Arena) -> usize {
    let counted = [
        NodeType::Headline,
        NodeType::List,
        NodeType::QuoteBlock,
        NodeType::VerseBlock,
        NodeType::CustomBlock,
    ];
    (0..arena.len())
        .map(|id| {
            std::iter::successors(Some(NodeId(id)), |&node| arena.get(node).parent)
                .filter(|&node| counted.contains(&arena.get(node).node_type))
                .count()
        })
        .max()
        .unwrap_or(0)
}

fn max_tree_depth(arena: &Arena) -> usize {
    (0..arena.len())
        .map(|id| std::iter::successors(Some(NodeId(id)), |&node| arena.get(node).parent).count())
        .max()
        .unwrap_or(0)
}

/// The deepest allowed list item may still hold one block, whose body stays text.
const MAX_LEVELS_WITH_TEXT_BLOCK: usize = MAX_NESTING_DEPTH + 1;

fn deepest_block_body(arena: &Arena) -> NodeId {
    (0..arena.len())
        .map(NodeId)
        .filter(|&id| arena.get(id).is(NodeType::BlockBody))
        .max_by_key(|&id| std::iter::successors(Some(id), |&node| arena.get(node).parent).count())
        .expect("block body")
}

#[test]
fn lists_inside_blocks_share_the_nesting_cap() {
    let input = lists_around_blocks(3, 0);
    let arena = parse_arena(&input);
    assert_eq!(source_text(&arena, arena.root_id()), input);
    assert_eq!(max_nesting_levels(&arena), MAX_LEVELS_WITH_TEXT_BLOCK);
    let body = deepest_block_body(&arena);
    let children = &arena.get(body).children;
    assert_eq!(children.len(), 1);
    assert!(arena.get(children[0]).is(NodeType::Text));
}

#[test]
fn many_list_and_block_layers_keep_the_tree_shallow() {
    let input = lists_around_blocks(12, 0);
    let arena = parse_arena(&input);
    assert_eq!(source_text(&arena, arena.root_id()), input);
    assert!(max_nesting_levels(&arena) <= MAX_LEVELS_WITH_TEXT_BLOCK);
    assert!(max_tree_depth(&arena) <= 3 * MAX_NESTING_DEPTH + 8);
}

const BODY_LINES: usize = 20_000;

fn large_quote() -> String {
    let body: String = (0..BODY_LINES)
        .map(|index| format!("- item *{index}* with [[https://example.com][a link]]\n"))
        .collect();
    format!("* Fake heading\n#+begin_quote\n{body}#+end_quote\nAfter the block\n")
}

fn stepped_sexp(input: &str, budget: usize) -> String {
    let mut parser = Parser::new(input);
    while !parser.advance(budget) {}
    parser.into_arena().to_sexp()
}

#[test]
fn large_quote_body_is_parsed_over_many_advance_calls() {
    let input = large_quote();
    let mut parser = Parser::new(&input);
    let mut calls_without_progress = 0;
    let mut position = parser.current_pos();
    while !parser.advance(256) {
        if parser.current_pos() == position {
            calls_without_progress += 1;
        }
        position = parser.current_pos();
    }

    assert!(calls_without_progress > BODY_LINES / 100);
}

#[test]
fn stepped_quote_body_equals_the_one_shot_parse() {
    let nested = "#+begin_quote\nouter *bold*\n#+begin_verse\ninner /it/\n#+end_verse\n- a\n- b\n#+end_quote\n";
    let input = format!("{}{nested}", large_quote());

    assert_eq!(stepped_sexp(&input, 3), stepped_sexp(&input, usize::MAX));
    assert_eq!(stepped_sexp(nested, 1), stepped_sexp(nested, usize::MAX));
}

#[test]
fn quote_body_closed_by_the_last_line_without_newline_is_parsed() {
    let input = "#+begin_quote\n*bold* text\n#+end_quote";

    assert_eq!(stepped_sexp(input, 1), stepped_sexp(input, usize::MAX));
    assert!(body_types(input).contains(&NodeType::Bold));
}

#[test]
fn grafting_a_wide_quote_body_adds_at_most_the_budget_per_advance() {
    let items: String = (0..10_000).map(|_| "- x\n").collect();
    let input = format!("#+begin_quote\n{items}#+end_quote\n");
    let mut parser = Parser::new(&input);
    let mut position = parser.current_pos();
    let mut nodes = parser.node_count();
    let mut largest_stationary_growth = 0;
    while !parser.advance(256) {
        if parser.current_pos() == position {
            largest_stationary_growth = largest_stationary_growth.max(parser.node_count() - nodes);
        }
        position = parser.current_pos();
        nodes = parser.node_count();
    }

    assert!(largest_stationary_growth > 0);
    assert!(largest_stationary_growth <= 256);
}
