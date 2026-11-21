use orgnote_parser::parser::parser::Parser;

fn parse(input: &str) -> String {
    let mut p = Parser::new(input);
    while !p.advance(256) {}
    p.into_arena().to_sexp()
}

#[test]
fn properties_block() {
    insta::assert_snapshot!(parse(":PROPERTIES:\n:ID: abc-123\n:TITLE: My Note\n:END:"));
}

#[test]
fn property_additive() {
    insta::assert_snapshot!(parse(":PROPERTIES:\n:TAGS+: work\n:END:"));
}

#[test]
fn logbook_drawer() {
    insta::assert_snapshot!(parse(":LOGBOOK:\nSome log entry\n:END:"));
}

#[test]
fn empty_drawer() {
    insta::assert_snapshot!(parse(":MYDRAWER:\n:END:"));
}

#[test]
fn properties_after_headline() {
    insta::assert_snapshot!(parse("* Heading\n:PROPERTIES:\n:ID: abc\n:END:"));
}

#[test]
fn colon_in_text_not_drawer() {
    insta::assert_snapshot!(parse("some text: not a drawer"));
}

#[test]
fn colon_at_line_start_no_close() {
    insta::assert_snapshot!(parse(":notclosed text"));
}

#[test]
fn nested_drawers_not_supported() {
    insta::assert_snapshot!(parse(":DRAWER:\n:INNER:\n:END:\n:END:"));
}

#[test]
fn end_outside_drawer_is_text() {
    insta::assert_snapshot!(parse(":END:"));
}

#[test]
fn end_plus_not_drawer_close() {
    insta::assert_snapshot!(parse(":PROPERTIES:\n:END+: value\n:END:"));
}

#[test]
fn block_inside_properties_routed_to_body() {
    insta::assert_snapshot!(parse(
        ":PROPERTIES:\n#+begin_src python\ncode\n#+end_src\n:ID: abc\n:END:"
    ));
}
