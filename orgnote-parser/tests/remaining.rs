use orgnote_parser::parser::parser::Parser;

fn parse(input: &str) -> String {
    let mut p = Parser::new(input);
    while !p.advance(256) {}
    p.into_arena().to_sexp()
}

// Comments
#[test]
fn comment_basic() {
    insta::assert_snapshot!(parse("# I am a comment"));
}

#[test]
fn comment_after_headline() {
    insta::assert_snapshot!(parse("* H\n# comment\ntext"));
}

#[test]
fn hash_no_space_is_not_comment() {
    insta::assert_snapshot!(parse("#notcomment"));
}

// Horizontal rule
#[test]
fn horizontal_rule_basic() {
    insta::assert_snapshot!(parse("-----"));
}

#[test]
fn horizontal_rule_long() {
    insta::assert_snapshot!(parse("----------"));
}

#[test]
fn four_dashes_not_rule() {
    insta::assert_snapshot!(parse("----"));
}

// Fixed width
#[test]
fn fixed_width_basic() {
    insta::assert_snapshot!(parse(": fixed text"));
}

#[test]
fn colon_no_space_not_fixed_width() {
    insta::assert_snapshot!(parse(":notfixedwidth"));
}

// LaTeX
#[test]
fn latex_environment_basic() {
    insta::assert_snapshot!(parse("\\begin{align*}\n2x = 4\n\\end{align*}"));
}

#[test]
fn latex_not_closed() {
    insta::assert_snapshot!(parse("\\begin{align*}\n2x = 4"));
}

#[test]
fn latex_in_headline() {
    insta::assert_snapshot!(parse("* H\n\\begin{eq}\nx=1\n\\end{eq}"));
}

// Entities
#[test]
fn entity_alpha() {
    insta::assert_snapshot!(parse("Some \\alpha text"));
}

#[test]
fn entity_unknown() {
    insta::assert_snapshot!(parse("Some \\unknown text"));
}

#[test]
fn entity_with_punctuation() {
    insta::assert_snapshot!(parse("Some \\alpha. text"));
}

#[test]
fn hash_not_comment_no_space() {
    insta::assert_snapshot!(parse("#notcomment"));
}

#[test]
fn hr_trailing_text_not_rule() {
    insta::assert_snapshot!(parse("----- not a rule"));
}

#[test]
fn latex_not_closed_is_fragment() {
    insta::assert_snapshot!(parse("\\begin{align*}\n2x = 4"));
}

#[test]
fn entity_at_line_start() {
    insta::assert_snapshot!(parse("\\alpha text"));
}

#[test]
fn indented_comment() {
    insta::assert_snapshot!(parse("  # indented comment"));
}

#[test]
fn src_block_with_header_args() {
    insta::assert_snapshot!(parse("#+BEGIN_SRC python -n 5\nprint('hello')\n#+END_SRC"));
}

#[test]
fn unclosed_properties_drawer() {
    insta::assert_snapshot!(parse(":PROPERTIES:\n:ID: foo\n\nsome text"));
}

#[test]
fn headline_with_priority_and_tags() {
    insta::assert_snapshot!(parse("* TODO [#A] Headline :tag1:tag2:\nContent\n"));
}

#[test]
fn scheduled_planning() {
    insta::assert_snapshot!(parse("* Task\nSCHEDULED: <2024-01-15 Mon>\n"));
}

#[test]
fn export_block_html() {
    insta::assert_snapshot!(parse(
        "#+BEGIN_EXPORT html\n<div>test</div>\n#+END_EXPORT\n"
    ));
}

#[test]
fn headline_without_newline_at_eof() {
    insta::assert_snapshot!(parse("* Headline"));
}

#[test]
fn planning_deadline() {
    insta::assert_snapshot!(parse("* Task\nDEADLINE: <2024-01-20 Mon>\n"));
}

#[test]
fn planning_multi_keywords() {
    insta::assert_snapshot!(parse(
        "* Task\nSCHEDULED: <2024-01-15 Mon>\nDEADLINE: <2024-01-20 Mon>\n"
    ));
}

#[test]
fn planning_closed() {
    insta::assert_snapshot!(parse("* Task\nCLOSED: [2024-01-10 Wed]\n"));
}

// ── Comprehensive JS-comparison tests ─────────────────────────────────────
#[test]
fn cmp_quote_block() {
    insta::assert_snapshot!(parse("#+BEGIN_QUOTE\nsome quote\n#+END_QUOTE\n"));
}
#[test]
fn cmp_table() {
    insta::assert_snapshot!(parse("| a | b |\n| 1 | 2 |\n"));
}
#[test]
fn cmp_link() {
    insta::assert_snapshot!(parse("[[https://example.com][Link text]]\n"));
}
#[test]
fn cmp_logbook_drawer() {
    insta::assert_snapshot!(parse(":LOGBOOK:\nsome log\n:END:\n"));
}
#[test]
fn cmp_timestamp_with_time() {
    insta::assert_snapshot!(parse("<2024-01-15 Mon 10:00>\n"));
}
#[test]
fn cmp_full_headline() {
    insta::assert_snapshot!(parse(
        "* TODO [#A] Task :tag1:tag2:\nSCHEDULED: <2024-01-15 Mon>\n"
    ));
}
#[test]
fn cmp_clock() {
    insta::assert_snapshot!(parse(
        "CLOCK: [2024-01-15 Mon 10:00]--[2024-01-15 Mon 11:00]\n"
    ));
}
#[test]
fn cmp_clock_in_headline() {
    insta::assert_snapshot!(parse(
        "* Task\nCLOCK: [2024-01-15 Mon 10:00]--[2024-01-15 Mon 11:00]\n"
    ));
}

#[test]
fn named_latex_fragment_takes_its_brackets() {
    let tree = parse("a \\sqrt[3]{x}y \\frac{a}{b");
    assert!(
        tree.contains(r#"(latexFragment [2-13] "\\sqrt[3]{x}""#),
        "{tree}"
    );
    assert!(
        tree.contains(r#"(latexFragment [15-23] "\\frac{a}""#),
        "{tree}"
    );
    assert!(tree.contains(r#"(text [23-25] "{b")"#), "{tree}");
}

#[test]
fn named_latex_fragment_is_never_an_entity() {
    let tree = parse("\\alpha{} \\foo* \\x[a]b");
    assert!(tree.contains(r#"(entity [0-8] "\\alpha{}")"#), "{tree}");
    assert!(tree.contains(r#"(latexFragment [9-14] "\\foo*""#), "{tree}");
    assert!(
        tree.contains(r#"(latexFragment [15-20] "\\x[a]""#),
        "{tree}"
    );
}

#[test]
fn line_break_before_latex_fragment() {
    let tree = parse("x \\\\\n\\end");
    assert!(tree.contains(r#"(lineBreak [2-4] "\\\\")"#), "{tree}");
    assert!(tree.contains(r#"(latexFragment [5-9] "\\end""#), "{tree}");
}
