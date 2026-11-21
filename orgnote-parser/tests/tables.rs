use orgnote_parser::parser::parser::Parser;

fn parse(input: &str) -> String {
    let mut p = Parser::new(input);
    while !p.advance(256) {}
    p.into_arena().to_sexp()
}

#[test]
fn simple_two_row_table() {
    insta::assert_snapshot!(parse("| a | b |\n| 1 | 2 |"));
}

#[test]
fn table_with_delimiter() {
    insta::assert_snapshot!(parse("| a | b |\n|---+---|\n| 1 | 2 |\n"));
}

#[test]
fn table_with_markup() {
    insta::assert_snapshot!(parse("| *bold* | /italic/ |"));
}

#[test]
fn table_in_headline() {
    insta::assert_snapshot!(parse("* H\n| col1 | col2 |\n| val1 | val2 |"));
}

#[test]
fn table_exits_on_blank_line() {
    insta::assert_snapshot!(parse("| a | b |\n\nnot table"));
}

#[test]
fn table_exits_on_headline() {
    insta::assert_snapshot!(parse("| a | b |\n* Headline"));
}

#[test]
fn single_column_table() {
    insta::assert_snapshot!(parse("| only |"));
}

#[test]
fn empty_cell() {
    insta::assert_snapshot!(parse("| a |  | c |"));
}

#[test]
fn three_column_table() {
    insta::assert_snapshot!(parse(
        "| Name | Age | City |\n|------+-----+------|\n| Alice | 30 | NY |"
    ));
}

#[test]
fn trailing_spaces_form_their_own_cell() {
    insta::assert_snapshot!(parse("| a |  "));
}

#[test]
fn delimiter_with_alignment() {
    insta::assert_snapshot!(parse("| a |\n|:---:|\n| b |"));
}

#[test]
fn not_delimiter_data_row() {
    insta::assert_snapshot!(parse("| ---data--- |"));
}

#[test]
fn table_newline_ownership_survives_stop_and_resume() {
    let input = "| a |\nend\n";
    let mut full = Parser::new(input);
    while !full.advance(256) {}
    let expected = full.into_arena().to_sexp();

    let mut resumed = Parser::new(input);
    resumed.set_stop_at(6);
    while !resumed.advance(256) {}
    resumed.clear_stop_at();
    while !resumed.advance(256) {}
    assert_eq!(resumed.into_arena().to_sexp(), expected);
}
