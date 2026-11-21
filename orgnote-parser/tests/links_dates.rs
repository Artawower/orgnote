use orgnote_parser::parser::parser::Parser;

fn parse(input: &str) -> String {
    let mut parser = Parser::new(input);
    while !parser.advance(256) {}
    parser.into_arena().to_sexp()
}

#[test]
fn link_url_only() {
    insta::assert_snapshot!(parse("[[https://example.com]]"));
}

#[test]
fn raw_link() {
    insta::assert_snapshot!(parse("Visit https://example.com/path now"));
}

#[test]
fn link_with_name() {
    insta::assert_snapshot!(parse("[[https://example.com][My Link]]"));
}

#[test]
fn link_org_id() {
    insta::assert_snapshot!(parse("[[id:abc-123][Note name]]"));
}

#[test]
fn date_active() {
    insta::assert_snapshot!(parse("<2024-01-15 Mon>"));
}

#[test]
fn date_inactive() {
    insta::assert_snapshot!(parse("[2024-01-15 Mon]"));
}

#[test]
fn date_with_time() {
    insta::assert_snapshot!(parse("<2024-01-15 Mon 14:30>"));
}

#[test]
fn date_range() {
    insta::assert_snapshot!(parse("<2024-01-15>--<2024-01-20>"));
}

#[test]
fn checkbox_unchecked() {
    insta::assert_snapshot!(parse("[ ]"));
}

#[test]
fn checkbox_checked() {
    insta::assert_snapshot!(parse("[x]"));
}

#[test]
fn checkbox_indeterminate() {
    insta::assert_snapshot!(parse("[-]"));
}

#[test]
fn progress_fraction() {
    insta::assert_snapshot!(parse("[1/3]"));
}

#[test]
fn progress_percent() {
    insta::assert_snapshot!(parse("[50%]"));
}

#[test]
fn single_bracket_not_link() {
    insta::assert_snapshot!(parse("[not a link]"));
}

#[test]
fn nested_link_in_headline() {
    insta::assert_snapshot!(parse("* [[id:abc][Note]]"));
}

#[test]
fn fraction_empty_numerator_is_not_progress() {
    insta::assert_snapshot!(parse("[/3]"));
}

#[test]
fn fraction_multiple_slashes_is_not_progress() {
    insta::assert_snapshot!(parse("[1/3/5]"));
}

#[test]
fn unmatched_bracket_becomes_text() {
    insta::assert_snapshot!(parse("[not a link]"));
}

#[test]
fn double_space_checkbox_is_not_checkbox() {
    insta::assert_snapshot!(parse("[  ]"));
}

#[test]
fn unclosed_double_bracket() {
    insta::assert_snapshot!(parse("[[unclosed"));
}

#[test]
fn link_embedded_in_text() {
    insta::assert_snapshot!(parse("before [[url]] after"));
}

#[test]
fn links_carry_link_type_meta() {
    let cases = [
        ("[[https://example.invalid/a.png]]", "image"),
        ("[[id:abc][Name]]", "id"),
        ("[[file:notes.org]]", "file"),
        ("[[https://example.invalid]]", "network"),
        ("[[some target]]", "raw"),
    ];
    for (input, expected) in cases {
        let mut parser = orgnote_parser::parser::parser::Parser::new(input);
        while !parser.advance(256) {}
        let json = parser.into_arena().to_json();
        let link = &json["children"][0]["children"][0];
        assert_eq!(link["type"], "link", "{input}");
        assert_eq!(link["meta"]["linkType"], expected, "{input}");
    }
}

#[test]
fn date_accepts_repeaters_and_warnings_in_any_order() {
    [
        "<2023-01-10 Tue ++1w +1d>",
        "<2023-01-10 Tue -2d +1w>",
        "[2023-01-10 Tue 10:00 +1w +2w -1d -3d]",
        "<2023-01-10 Tue .+1d --2h>",
    ]
    .into_iter()
    .for_each(|input| {
        let tree = parse(input);
        assert!(tree.contains("(date [0-"), "{input:?}: {tree}");
    });
}

#[test]
fn date_range_takes_second_date_with_two_repeaters() {
    let tree = parse("<2023-01-09 Mon>--<2023-01-10 Tue ++1w +1d>");
    assert!(tree.contains("(dateRange [0-43]"), "{tree}");
}

#[test]
fn date_rejects_unknown_marks() {
    [
        "<2023-01-10 Tue +1x>",
        "<2023-01-10 Tue ++w>",
        "<2023-01-10 Tue +++1w>",
    ]
    .into_iter()
    .for_each(|input| assert!(!parse(input).contains("(date "), "{input:?}"));
}

#[test]
fn date_accepts_org_day_names_and_times() {
    [
        "<2023-01-10 Вт>",
        "<2023-01-10 mar.>",
        "<2023-01-10>",
        "<2023-01-10 Tue 9:00>",
        "<2023-01-10 Tue 10:00-11:30 +1w>",
        "[2023-01-10 10:00]",
    ]
    .into_iter()
    .for_each(|input| assert!(parse(input).contains("(date [0-"), "{input:?}"));
}

#[test]
fn date_rejects_text_after_timestamp_parts() {
    [
        "<2023-01-10 Tue foo bar>",
        "<2023-01-10 Tue 10:00 Wed>",
        "<2023-01-10 Tue 10:00-11>",
        "< 2023-01-10 Tue>",
    ]
    .into_iter()
    .for_each(|input| assert!(!parse(input).contains("(date "), "{input:?}"));
}

#[test]
fn network_url_len_matches_known_prefixes_case_insensitively() {
    use orgnote_parser::parser::handlers::link::network_url_len;
    [
        ("https://example.invalid/a b", Some(25)),
        ("HTTP://example.invalid", Some(22)),
        ("ftp://host/путь\tx", Some("ftp://host/путь".len())),
        ("file:///tmp/x", Some(13)),
        ("www.example.invalid", Some(19)),
        ("FTP.example.invalid", Some(19)),
        ("https://", None),
        ("www.", None),
        ("mailto:a@b", None),
        ("xhttps://a", None),
        ("", None),
    ]
    .into_iter()
    .for_each(|(text, expected)| assert_eq!(network_url_len(text), expected, "{text:?}"));
}

#[test]
fn raw_link_uses_network_url_matcher() {
    let tree = parse("see WWW.example.invalid/x, then");
    assert!(
        tree.contains(r#"(rawLink [4-25] "WWW.example.invalid/x")"#),
        "{tree}"
    );
    assert!(!parse("see https:// then").contains("rawLink"));
}
