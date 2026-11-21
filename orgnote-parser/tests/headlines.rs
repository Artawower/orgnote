use orgnote_parser::{parser::parser::Parser, types::config::ParserConfig};

fn parse(input: &str) -> String {
    let mut parser = Parser::new(input);
    while !parser.advance(256) {}
    parser.into_arena().to_sexp()
}

#[test]
fn custom_todo_keywords_are_respected() {
    let config = ParserConfig {
        todo_keywords: vec!["NEXT".to_string(), "DONE".to_string()],
        ..ParserConfig::default()
    };
    let mut parser = Parser::with_config("* NEXT task", config);
    while !parser.advance(256) {}
    let json = parser.into_arena().to_json();

    assert_eq!(
        json["children"][0]["title"]["children"][1]["type"],
        "todoKeyword"
    );
}

#[test]
fn h1_basic() {
    insta::assert_snapshot!(parse("* Hello"));
}

#[test]
fn h2_nested() {
    insta::assert_snapshot!(parse("* H1\n** H2"));
}

#[test]
fn h1_with_section() {
    insta::assert_snapshot!(parse("* Headline\nsome text"));
}

#[test]
fn h1_todo() {
    insta::assert_snapshot!(parse("* TODO my task"));
}

#[test]
fn multiple_headlines() {
    insta::assert_snapshot!(parse("* First\n* Second"));
}

#[test]
fn headline_with_body() {
    insta::assert_snapshot!(parse("* Title\nBody text\n\n* Second"));
}

#[test]
fn star_without_space_is_not_headline() {
    insta::assert_snapshot!(parse("*nospace"));
}

#[test]
fn headline_level_3() {
    insta::assert_snapshot!(parse("*** Triple level"));
}

#[test]
fn todo_only_at_start_of_title() {
    insta::assert_snapshot!(parse("* My TODO task"));
}

#[test]
fn text_before_headline() {
    insta::assert_snapshot!(parse("preamble\n* Headline"));
}

#[test]
fn headline_todo_only() {
    insta::assert_snapshot!(parse("* TODO"));
}

#[test]
fn headline_with_tags() {
    insta::assert_snapshot!(parse("* Headline :tag1:tag2:\n"));
}

#[test]
fn headline_with_noexport_tag() {
    insta::assert_snapshot!(parse("* Headline :noexport:\n"));
}

#[test]
fn headline_priority_only() {
    insta::assert_snapshot!(parse("* [#B] No todo just priority\n"));
}

#[test]
fn headline_todo_priority_tags() {
    insta::assert_snapshot!(parse("* DONE [#A] Full example :tag1:\n"));
}

#[test]
fn headline_tags_no_space_not_taglist() {
    // ':' attached to text without space before should NOT become tagList
    insta::assert_snapshot!(parse("* Headline:tag1:tag2:\n"));
}

#[test]
fn priority_after_todo_is_parsed_when_markup_precedes_tags() {
    let mut parser = Parser::new("* TODO [#A] Task *bold* :tag:\n");
    while !parser.advance(256) {}
    let json = parser.into_arena().to_json();
    let title = json["children"][0]["title"]["children"]
        .as_array()
        .into_iter()
        .flatten()
        .map(|node| node["type"].as_str().unwrap_or_default().to_string())
        .collect::<Vec<_>>();
    assert_eq!(
        title,
        [
            "operator",
            "todoKeyword",
            "text",
            "priority",
            "text",
            "bold",
            "text",
            "tagList",
            "newLine"
        ]
    );
}

#[test]
fn last_headline_without_newline_keeps_priority_and_tags() {
    insta::assert_snapshot!(parse("* TODO [#A] Task :tag:"));
}

#[test]
fn tags_with_underscores_are_a_tag_list() {
    insta::assert_snapshot!(parse("* H :my_tag:other:\n* Text with a_b :not_tag"));
}
