use orgnote_parser::parser::parser::Parser;

fn parse(input: &str) -> String {
    let mut p = Parser::new(input);
    while !p.advance(256) {}
    p.into_arena().to_sexp()
}

#[test]
fn keyword_title() {
    insta::assert_snapshot!(parse("#+title: My Note"));
}

#[test]
fn keyword_id() {
    insta::assert_snapshot!(parse("#+id: abc-123"));
}

#[test]
fn multiple_keywords() {
    insta::assert_snapshot!(parse("#+title: Note\n#+id: abc\n* Headline"));
}

#[test]
fn src_block_basic() {
    insta::assert_snapshot!(parse("#+begin_src python\nprint('hello')\n#+end_src"));
}

#[test]
fn src_block_no_lang() {
    insta::assert_snapshot!(parse("#+begin_src\ncode\n#+end_src"));
}

#[test]
fn src_block_with_args() {
    insta::assert_snapshot!(parse("#+begin_src python :results output\ncode\n#+end_src"));
}

#[test]
fn quote_block() {
    insta::assert_snapshot!(parse("#+begin_quote\nQuoted text\n#+end_quote"));
}

#[test]
fn example_block() {
    insta::assert_snapshot!(parse("#+begin_example\nexample\n#+end_example"));
}

#[test]
fn comment_block() {
    insta::assert_snapshot!(parse("#+begin_comment\ncomment\n#+end_comment"));
}

#[test]
fn block_in_headline() {
    insta::assert_snapshot!(parse("* H\n#+begin_src rust\nfn main() {}\n#+end_src"));
}

#[test]
fn unclosed_block() {
    insta::assert_snapshot!(parse("#+begin_src python\ncode without end"));
}

#[test]
fn keywords_before_headline() {
    insta::assert_snapshot!(parse("#+title: Note\n#+author: Me\n\n* H1"));
}

#[test]
fn filetags_value_is_tag_list() {
    insta::assert_snapshot!(parse("#+FILETAGS: :a:b:\n"));
}

#[test]
fn unclosed_block_body_keeps_markup_and_links() {
    insta::assert_snapshot!(parse("#+begin_src js\ntext *bold* [[a.png]]\n"));
}

#[test]
fn consecutive_html_keywords_form_inline_html() {
    insta::assert_snapshot!(parse("#+html: <b>x</b>\n#+HTML: <i>y</i>\ntext\n"));
}
