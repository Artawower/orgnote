use orgnote_parser::parser::parser::Parser;

fn parse(input: &str) -> String {
    let mut p = Parser::new(input);
    while !p.advance(256) {}
    p.into_arena().to_sexp()
}

#[test]
fn single_line_paragraph() {
    insta::assert_snapshot!(parse("some text"));
}

#[test]
fn multiline_paragraph() {
    insta::assert_snapshot!(parse("line one\nline two"));
}

#[test]
fn two_paragraphs_blank_line() {
    insta::assert_snapshot!(parse("first para\n\nsecond para"));
}

#[test]
fn paragraph_in_headline() {
    insta::assert_snapshot!(parse("* H\nsome text"));
}

#[test]
fn paragraph_with_markup() {
    insta::assert_snapshot!(parse("text *bold* end"));
}

#[test]
fn list_no_paragraph() {
    insta::assert_snapshot!(parse("- item"));
}

#[test]
fn paragraph_then_list() {
    insta::assert_snapshot!(parse("intro text\n- item"));
}

#[test]
fn paragraph_ends_before_headline() {
    insta::assert_snapshot!(parse("text\n* H"));
}

#[test]
fn src_block_no_paragraph() {
    insta::assert_snapshot!(parse("#+begin_src python\ncode\n#+end_src"));
}

#[test]
fn paragraph_around_block() {
    insta::assert_snapshot!(parse("before\n#+begin_src python\ncode\n#+end_src\nafter"));
}

#[test]
fn keywords_no_paragraph() {
    insta::assert_snapshot!(parse("#+title: Note\n#+id: abc"));
}

#[test]
fn empty_section_no_paragraph() {
    insta::assert_snapshot!(parse("* H\n* H2"));
}
