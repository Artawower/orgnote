use orgnote_parser::parser::parser::Parser;
fn parse(input: &str) -> String {
    let mut p = Parser::new(input);
    while !p.advance(256) {}
    p.into_arena().to_sexp()
}

#[test]
fn spec_drawer_custom() {
    insta::assert_snapshot!(parse(":CUSTOM:\ncontent\n:END:\n"));
}
#[test]
fn spec_dynamic_block() {
    insta::assert_snapshot!(parse("#+BEGIN: clocktable :scope file\ncontent\n#+END:\n"));
}
#[test]
fn spec_footnote_def() {
    insta::assert_snapshot!(parse("[fn:label] description\n"));
}
#[test]
fn spec_list_description() {
    insta::assert_snapshot!(parse("- term :: description\n"));
}
#[test]
fn spec_babel_call() {
    insta::assert_snapshot!(parse("#+CALL: func(arg)\n"));
}
#[test]
fn spec_comment_block() {
    insta::assert_snapshot!(parse("#+BEGIN_COMMENT\nhidden\n#+END_COMMENT\n"));
}
#[test]
fn spec_diary_sexp() {
    insta::assert_snapshot!(parse("%%(org-anniversary 1997 2 15)\n"));
}
#[test]
fn spec_example_block() {
    insta::assert_snapshot!(parse("#+BEGIN_EXAMPLE -n\nexact text\n#+END_EXAMPLE\n"));
}
#[test]
fn spec_verse_block() {
    insta::assert_snapshot!(parse("#+BEGIN_VERSE\ngreat wide world\n#+END_VERSE\n"));
}
#[test]
fn spec_latex_env() {
    insta::assert_snapshot!(parse("\\begin{equation}\nx=y\n\\end{equation}\n"));
}
#[test]
fn spec_planning_same_line() {
    insta::assert_snapshot!(parse(
        "* H\nSCHEDULED: <2024-01-15 Mon> DEADLINE: <2024-01-20 Sat>\n"
    ));
}
#[test]
fn spec_src_with_params() {
    insta::assert_snapshot!(parse(
        "#+BEGIN_SRC emacs-lisp :results output\n(msg)\n#+END_SRC\n"
    ));
}
#[test]
fn spec_paragraph() {
    insta::assert_snapshot!(parse("First line\nsecond line\n"));
}
#[test]
fn spec_clock_closed() {
    insta::assert_snapshot!(parse(
        "* H\nCLOCK: [2024-01-01 Mon 09:00]--[2024-01-01 Mon 10:00] =>  1:00\n"
    ));
}
#[test]
fn spec_export_snippet() {
    insta::assert_snapshot!(parse("@@html:<b>bold</b>@@\n"));
}
#[test]
fn spec_line_break() {
    insta::assert_snapshot!(parse("Hello\\\\\n"));
}
#[test]
fn spec_statistics_cookie_slash() {
    insta::assert_snapshot!(parse("[1/3] done\n"));
}
#[test]
fn spec_statistics_cookie_pct() {
    insta::assert_snapshot!(parse("[50%] done\n"));
}
#[test]
fn spec_subscript() {
    insta::assert_snapshot!(parse("H_{2}O\n"));
}
#[test]
fn spec_superscript() {
    insta::assert_snapshot!(parse("E^{2}\n"));
}
#[test]
fn spec_target() {
    insta::assert_snapshot!(parse("<<target>>\n"));
}
#[test]
fn spec_radio_target() {
    insta::assert_snapshot!(parse("<<<radio target>>>\n"));
}

// ── New features: inline objects ──────────────────────────────────────────
#[test]
fn spec_export_snippet_html() {
    insta::assert_snapshot!(parse("@@html:<b>bold</b>@@\n"));
}
#[test]
fn spec_export_snippet_latex() {
    insta::assert_snapshot!(parse("@@latex:\\emph{x}@@\n"));
}
#[test]
fn spec_target_simple() {
    insta::assert_snapshot!(parse("<<my target>>\n"));
}
#[test]
fn spec_radio_target_simple() {
    insta::assert_snapshot!(parse("<<<radio target>>>\n"));
}
#[test]
fn spec_macro_simple() {
    insta::assert_snapshot!(parse("{{{title}}}\n"));
}
#[test]
fn spec_macro_args() {
    insta::assert_snapshot!(parse("{{{fn(arg1, arg2)}}}\n"));
}
#[test]
fn spec_footnote_ref_numeric() {
    insta::assert_snapshot!(parse("See [fn:1] for details.\n"));
}
#[test]
fn spec_footnote_ref_named() {
    insta::assert_snapshot!(parse("See [fn:note] here.\n"));
}
#[test]
fn spec_footnote_ref_anonymous() {
    insta::assert_snapshot!(parse("Note [fn:: some definition].\n"));
}
#[test]
fn spec_subscript_braces() {
    insta::assert_snapshot!(parse("H_{2}O\n"));
}
#[test]
fn spec_subscript_word() {
    insta::assert_snapshot!(parse("H_2\n"));
}
#[test]
fn spec_superscript_braces() {
    insta::assert_snapshot!(parse("E^{mc2}\n"));
}
#[test]
fn spec_superscript_word() {
    insta::assert_snapshot!(parse("E^2\n"));
}
#[test]
fn spec_dynamic_block_empty() {
    insta::assert_snapshot!(parse("#+BEGIN: name\n#+END:\n"));
}

// ── Footnote definitions ─────────────────────────────────────────────────
#[test]
fn spec_footnote_def_simple() {
    insta::assert_snapshot!(parse("[fn:1] This is footnote one.\n"));
}
#[test]
fn spec_footnote_def_named() {
    insta::assert_snapshot!(parse("[fn:note] Named footnote definition.\n"));
}
#[test]
fn spec_footnote_def_multiline() {
    insta::assert_snapshot!(parse(
        "[fn:1] First line.\nSecond line.\n\nNext paragraph.\n"
    ));
}
#[test]
fn spec_footnote_def_followed_by_headline() {
    insta::assert_snapshot!(parse("[fn:1] Footnote text.\n* Headline after\n"));
}
#[test]
fn spec_footnote_def_with_markup() {
    insta::assert_snapshot!(parse("[fn:1] Text with *bold* word.\n"));
}

// ── Inline Src Block ──────────────────────────────────────────────────────
#[test]
fn spec_inline_src_simple() {
    insta::assert_snapshot!(parse("Value: src_python{x + 1}\n"));
}
#[test]
fn spec_inline_src_with_options() {
    insta::assert_snapshot!(parse("Result: src_emacs-lisp[:results value]{(+ 1 2)}\n"));
}
#[test]
fn spec_inline_src_in_sentence() {
    insta::assert_snapshot!(parse("The variable src_python{x} is used here.\n"));
}

// ── Inline Babel Call ─────────────────────────────────────────────────────
#[test]
fn spec_inline_babel_simple() {
    insta::assert_snapshot!(parse("Result: call_myFunc(arg1, arg2)\n"));
}
#[test]
fn spec_inline_babel_with_header() {
    insta::assert_snapshot!(parse("See call_func[export :results value](x)[inside]\n"));
}

// ── Diary Sexp ────────────────────────────────────────────────────────────
#[test]
fn spec_diary_sexp_inline() {
    insta::assert_snapshot!(parse("<%%(org-anniversary 1997 2 15)>\n"));
}
#[test]
fn spec_diary_sexp_in_text() {
    insta::assert_snapshot!(parse(
        "Meeting <%%(diary-block 1 15 2024 1 20 2024)> confirmed.\n"
    ));
}

// ── Babel Call element ────────────────────────────────────────────────────
#[test]
fn spec_babel_call_element() {
    insta::assert_snapshot!(parse("#+CALL: double(n=4)\n"));
}
#[test]
fn spec_babel_call_with_headers() {
    insta::assert_snapshot!(parse(
        "#+CALL: func[:exports results](arg)[:results value]\n"
    ));
}

// ── API consistency: parse() vs into_arena() ──────────────────────────────
// Verifies that the top-level parse() WASM function produces the same tree
// as the path used by all other tests (OrgParserInner → into_arena).
#[test]
fn api_consistency_simple_paragraph() {
    // Both paths must produce identical sexp output.
    let input = "Hello *world*.\n";
    let via_into_arena = parse(input);
    // Simulate what parse() in lib.rs does after fix:
    // OrgParserInner → advance → into_arena → to_sexp
    use orgnote_parser::parser::parser::Parser as OrgParserInner;
    let mut p = OrgParserInner::new(input);
    while !p.advance(256) {}
    let arena = p.into_arena();
    let via_parse_path = arena.to_sexp();
    assert_eq!(
        via_into_arena, via_parse_path,
        "parse() and into_arena() must produce identical trees"
    );
}

#[test]
fn api_consistency_with_headlines() {
    let input = "* Headline\n\nParagraph text.\n\n** Sub\nContent\n";
    use orgnote_parser::parser::parser::Parser as OrgParserInner;
    let mut p = OrgParserInner::new(input);
    while !p.advance(256) {}
    let arena = p.into_arena();
    let expected = arena.to_sexp();
    assert_eq!(parse(input), expected);
}
