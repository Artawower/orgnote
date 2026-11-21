use orgnote_parser::parser::parser::Parser;

fn parse(input: &str) -> String {
    let mut parser = Parser::new(input);
    while !parser.advance(256) {}
    parser.into_arena().to_sexp()
}

#[test]
fn bold_basic() {
    insta::assert_snapshot!(parse("*bold*"));
}

#[test]
fn italic_basic() {
    insta::assert_snapshot!(parse("/italic/"));
}

#[test]
fn inline_code() {
    insta::assert_snapshot!(parse("~code~"));
}

#[test]
fn verbatim() {
    insta::assert_snapshot!(parse("=verbatim="));
}

#[test]
fn strikethrough() {
    insta::assert_snapshot!(parse("+strike+"));
}

#[test]
fn underline() {
    insta::assert_snapshot!(parse("_under_"));
}

#[test]
fn unclosed_bold() {
    insta::assert_snapshot!(parse("*unclosed"));
}

#[test]
fn bold_not_at_space() {
    insta::assert_snapshot!(parse("* not bold*"));
}

#[test]
fn bold_in_headline() {
    insta::assert_snapshot!(parse("* Headline *bold* text"));
}

#[test]
fn nested_markup() {
    insta::assert_snapshot!(parse("*bold /italic/ end*"));
}

#[test]
fn plain_text_with_star() {
    insta::assert_snapshot!(parse("2*3 is not bold"));
}

#[test]
fn verbatim_with_markup_inside() {
    insta::assert_snapshot!(parse("=code /not italic/ here="));
}

#[test]
fn inline_code_with_markup_inside() {
    insta::assert_snapshot!(parse("~code *not bold* here~"));
}

#[test]
fn unclosed_inner_markup_unwinds() {
    insta::assert_snapshot!(parse("*bold /italic end*"));
}

#[test]
fn markup_does_not_cross_line() {
    insta::assert_snapshot!(parse("*unclosed\nstill here*"));
}

#[test]
fn markup_opens_right_after_outer_marker() {
    insta::assert_snapshot!(parse("x +*w*+ y"));
}

#[test]
fn latex_fragments_follow_org_syntax() {
    insta::assert_snapshot!(parse(
        "$a^2$ and $$x$$, \\(y\\) \\[z\\] $x$.\nno: a $5 and $6, $ x$\n"
    ));
}

#[test]
fn latex_dollar_post_follows_emacs_syntax_classes() {
    let fragment_after = "!\"#'(),.:;<>?@[]^`{} \u{3002}\u{2014}\u{2013}\u{ab}\u{bb}\u{201c}\u{201d}\u{2018}\u{2019}\u{2026}\u{a1}\u{bf}\u{a7}\u{203b}\u{2030}\u{ff0c}\u{3001}";
    let text_after =
        "%&*+-/0=A\\_a|~\u{b7}\u{d7}\u{2211}\u{f7}\u{b1}\u{20ac}\u{1f600}\u{b6}\u{ff1a}";
    let cases = fragment_after
        .chars()
        .map(|post| (post, true))
        .chain(text_after.chars().map(|post| (post, false)));
    for (post, is_fragment) in cases {
        let input = format!("$x${post}");
        let mut parser = Parser::new(&input);
        while !parser.advance(256) {}
        let json = parser.into_arena().to_json();
        let first = &json["children"][0]["children"][0]["type"];
        assert_eq!(first == "latexFragment", is_fragment, "{input:?}");
    }
}
