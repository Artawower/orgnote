use orgnote_parser::parser::parser::Parser;

#[test]
fn parse_empty_string() {
    let mut parser = Parser::new("");
    while !parser.advance(256) {}
    let arena = parser.into_arena();
    insta::assert_snapshot!(arena.to_sexp(), @"(root [0-0])");
}

#[test]
fn parse_plain_text() {
    let mut parser = Parser::new("Hello world");
    while !parser.advance(256) {}
    let arena = parser.into_arena();
    insta::assert_snapshot!(arena.to_sexp());
}

#[test]
fn parse_newline_only() {
    let mut parser = Parser::new("\n");
    while !parser.advance(256) {}
    let arena = parser.into_arena();
    insta::assert_snapshot!(arena.to_sexp());
}

#[test]
fn stop_at_position() {
    let mut parser = Parser::new("Hello world\nsecond line\n");
    parser.set_stop_at(5);
    while !parser.advance(256) {}
    let arena = parser.into_arena();
    insta::assert_snapshot!(arena.to_sexp());
}

#[test]
fn stopped_parse_is_not_a_complete_document() {
    let mut parser = Parser::new("first second\nthird\n");
    parser.set_stop_at(5);

    assert!(parser.advance(256));
    assert!(!parser.is_complete());

    parser.clear_stop_at();
    while !parser.advance(256) {}

    assert!(parser.is_complete());
}

#[test]
fn stop_position_uses_utf16_code_units() {
    let mut parser = Parser::new("Ж Ж\ntail\n");
    parser.set_stop_at(2);

    assert!(parser.advance(256));
    assert_eq!(parser.current_pos(), "Ж Ж\n".len());
    assert_eq!(parser.current_utf16_pos(), 4);
    assert_eq!(parser.stopped_at(), Some(4));
}

#[test]
fn a_stop_on_the_last_line_lets_the_parse_complete() {
    let mut parser = Parser::new("Hello world");
    parser.set_stop_at(5);
    while !parser.advance(256) {}

    assert!(parser.is_complete());
    assert_eq!(parser.stopped_at(), None);
}
