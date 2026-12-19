use orgnote_parser::{FlatOrgTree, OrgParser, parse_flat_with_meta};

type Columns = (
    (Vec<u8>, Vec<u32>, Vec<u32>, Vec<i32>),
    (String, Vec<i32>, String, Vec<i32>),
    (Option<String>, String, Vec<i32>),
);

fn columns(tree: &FlatOrgTree) -> Columns {
    (
        (tree.types(), tree.starts(), tree.ends(), tree.parents()),
        (
            tree.value_text(),
            tree.value_ends(),
            tree.extras_text(),
            tree.extras_ends(),
        ),
        (tree.meta_json(), tree.headings_text(), tree.heading_ends()),
    )
}

fn parse_to_end(parser: &mut OrgParser) -> usize {
    let mut slices = 1;
    while !parser.advance() {
        slices += 1;
    }
    slices
}

fn long_document() -> String {
    (0..400)
        .map(|index| format!("* Heading {index}\nSome *bold* text {index}\n"))
        .collect()
}

#[test]
fn finishing_a_complete_parse_equals_parse_flat_with_meta() {
    let text = format!("#+TITLE: Fake note\n{}", long_document());
    let mut parser = OrgParser::new(&text);
    parse_to_end(&mut parser);

    assert_eq!(
        columns(&finish_flat(&mut parser)),
        columns(&parse_flat_with_meta(&text))
    );
}

#[test]
fn a_long_document_takes_several_slices() {
    let mut parser = OrgParser::new(&long_document());

    assert!(parse_to_end(&mut parser) > 1);
}

#[test]
fn a_stopped_parse_finishes_early_and_has_no_metadata() {
    let text = format!("#+TITLE: Fake note\n{}", long_document());
    let mut parser = OrgParser::new(&text);
    parser.stop_at(100);
    parse_to_end(&mut parser);

    assert!(parser.stopped_at().is_some());
    let tree = finish_flat(&mut parser);
    let root_end = tree.ends()[0] as usize;
    assert!(root_end >= 100 && root_end < text.len());
    assert_eq!(tree.meta_json(), None);
}

#[test]
fn a_stopped_parse_covers_the_text_up_to_the_stop_within_its_line() {
    let text = long_document();
    let line_end = text[30..]
        .find('\n')
        .map_or(text.len(), |offset| 30 + offset + 1);
    let mut parser = OrgParser::new(&text);
    parser.stop_at(30);
    parse_to_end(&mut parser);
    let root_end = finish_flat(&mut parser).ends()[0] as usize;

    assert!((30..=line_end).contains(&root_end));
}

#[test]
fn finishing_uses_utf16_ranges() {
    let text = "Привет 👋 *мир*\n";
    let mut parser = OrgParser::new(text);
    parse_to_end(&mut parser);

    assert_eq!(
        columns(&finish_flat(&mut parser)),
        columns(&parse_flat_with_meta(text))
    );
}

fn utf16_len(text: &str) -> usize {
    text.encode_utf16().count()
}

const STOPS_PER_INPUT: usize = 150;

fn stop_positions(text: &str) -> impl Iterator<Item = usize> + '_ {
    let step = (text.len() / STOPS_PER_INPUT).max(1);
    let mut positions: Vec<usize> = text
        .char_indices()
        .step_by(step)
        .map(|(byte, _)| utf16_len(&text[..byte]))
        .collect();
    positions.push(utf16_len(text));
    positions.into_iter()
}

fn corpus_inputs() -> Vec<String> {
    let corpus: serde_json::Value =
        serde_json::from_str(include_str!("fixtures/corpus.json")).expect("corpus is JSON");
    let edge_cases = [
        "* A\n",
        "#+begin_src js\ncode\n#+end_src\nafter\n",
        "#+begin_src js\ncode\n#+end_src",
        "#+TITLE: Fake note\n* A\n",
        "Привет 👋 *мир*\nline\n",
    ];
    corpus
        .as_array()
        .expect("corpus is a list")
        .iter()
        .filter_map(|case| case["text"].as_str().map(str::to_owned))
        .chain(edge_cases.map(str::to_owned))
        .collect()
}

#[test]
fn a_stopped_parse_covers_at_least_its_stop_at_every_position() {
    for text in corpus_inputs() {
        for pos in stop_positions(&text) {
            let mut parser = OrgParser::new(&text);
            parser.stop_at(pos);
            parse_to_end(&mut parser);
            let stopped_at = parser.stopped_at();
            let root_end = finish_flat(&mut parser).ends()[0] as usize;
            let covered = stopped_at.unwrap_or(utf16_len(&text));

            assert!(covered >= pos, "{text:?} stop {pos} reported {covered}");
            assert!(
                root_end >= covered,
                "{text:?} stop {pos} ends at {root_end}"
            );
        }
    }
}

#[test]
fn a_stop_on_the_last_line_completes_the_parse_with_metadata() {
    let text = "#+TITLE: Fake note\n* A\n";
    for pos in [utf16_len(text), utf16_len(text) - 2, 1000] {
        let mut parser = OrgParser::new(text);
        parser.stop_at(pos);
        parse_to_end(&mut parser);

        assert_eq!(parser.stopped_at(), None);
        assert_eq!(
            columns(&finish_flat(&mut parser)),
            columns(&parse_flat_with_meta(text))
        );
    }
}

#[test]
fn a_stop_inside_headline_stars_keeps_the_whole_line() {
    let text = "* A\nnext\n";
    let mut parser = OrgParser::new(text);
    parser.stop_at(1);
    parse_to_end(&mut parser);

    assert_eq!(parser.stopped_at(), Some(4));
    assert_eq!(finish_flat(&mut parser).ends()[0], 4);
}

#[test]
fn the_earliest_stop_wins_and_a_later_one_is_ignored() {
    let text = long_document();
    let mut parser = OrgParser::new(&text);
    parser.stop_at(40);
    parser.stop_at(10);
    parser.stop_at(300);
    parse_to_end(&mut parser);

    assert_eq!(parser.stopped_at(), Some("* Heading 0\n".len()));
}

#[test]
fn a_parse_resumes_to_eof_after_a_slice_ends_on_the_last_token() {
    let text = format!("#+TITLE: Fake note\n{}", "a b c\n".repeat(84));
    let mut parser = OrgParser::new(&text);
    while !parser.advance() {
        if parser.parsed_pos() == utf16_len(&text) {
            parser.stop_at(parser.parsed_pos());
        }
    }

    assert_eq!(parser.stopped_at(), None);
    let meta = finish_flat(&mut parser).meta_json().expect("root meta");
    assert!(meta.contains("Fake note"));
}

fn finish_flat(parser: &mut OrgParser) -> FlatOrgTree {
    finish_in_steps(parser).0
}

fn finish_in_steps(parser: &mut OrgParser) -> (FlatOrgTree, usize) {
    let mut steps = 1;
    while !parser.finish_step() {
        assert!(parser.take_flat().is_none(), "no tree before the last step");
        steps += 1;
    }
    (
        parser.take_flat().expect("a tree after the last step"),
        steps,
    )
}

fn many_nodes_document() -> String {
    (0..3000)
        .map(|index| {
            format!("* Heading {index}\n- item *bold* /it/ [[https://example.com][link]]\n")
        })
        .collect()
}

#[test]
fn finishing_in_steps_equals_parse_flat_with_meta_of_a_complete_parse() {
    let text = format!("#+TITLE: Fake note\n{}", many_nodes_document());
    let mut parser = OrgParser::new(&text);
    parse_to_end(&mut parser);
    let (tree, steps) = finish_in_steps(&mut parser);

    assert!(
        steps > 9,
        "passes, metadata and several flatten steps: {steps}"
    );
    assert_eq!(columns(&tree), columns(&parse_flat_with_meta(&text)));
}

#[test]
fn finishing_a_stopped_parse_in_steps_is_repeatable() {
    let text = many_nodes_document();
    let stopped = |text: &str| {
        let mut parser = OrgParser::new(text);
        parser.stop_at(text.len() / 2);
        parse_to_end(&mut parser);
        parser
    };
    let (stepped, _) = finish_in_steps(&mut stopped(&text));

    assert_eq!(
        columns(&stepped),
        columns(&finish_flat(&mut stopped(&text)))
    );
}

#[test]
fn finish_step_ends_parsing_early() {
    let text = long_document();
    let mut parser = OrgParser::new(&text);
    parser.advance();
    let (tree, _) = finish_in_steps(&mut parser);

    assert!(parser.advance());
    assert!((tree.ends()[0] as usize) < text.len());
}
