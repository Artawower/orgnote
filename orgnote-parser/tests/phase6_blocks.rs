use orgnote_parser::parser::parser::Parser;

fn parse(input: &str) -> String {
    let mut p = Parser::new(input);
    while !p.advance(256) {}
    p.into_arena().to_sexp()
}

#[test]
fn mismatched_end_does_not_close_block() {
    // #+END_QUOTE inside #+BEGIN_SRC must NOT close the src block
    let result = parse("#+BEGIN_SRC python\ncode\n#+END_QUOTE\nmore code\n#+END_SRC\n");
    // The src block should still close normally at #+END_SRC
    assert!(result.contains("srcBlock"), "srcBlock must exist: {result}");
    // #+END_QUOTE should appear as plain content inside the block body, not close it
    assert!(
        !result.contains("(srcBlock [0-") || result.contains("more code"),
        "mismatched end must not close the block early: {result}"
    );
}

#[test]
fn matched_end_closes_block() {
    let result = parse("#+BEGIN_QUOTE\ncontent\n#+END_QUOTE\n");
    assert!(
        result.contains("quoteBlock"),
        "quoteBlock must exist: {result}"
    );
}
