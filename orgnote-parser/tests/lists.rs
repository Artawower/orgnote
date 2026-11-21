use orgnote_parser::parser::parser::Parser;

fn parse(input: &str) -> String {
    let mut parser = Parser::new(input);
    while !parser.advance(256) {}
    parser.into_arena().to_sexp()
}

#[test]
fn unordered_single() {
    insta::assert_snapshot!(parse("- item"));
}

#[test]
fn unordered_multiple() {
    insta::assert_snapshot!(parse("- first\n- second\n- third"));
}

#[test]
fn ordered_single() {
    insta::assert_snapshot!(parse("1. item"));
}

#[test]
fn ordered_multiple() {
    insta::assert_snapshot!(parse("1. first\n2. second"));
}

#[test]
fn nested_list() {
    insta::assert_snapshot!(parse("- level1\n  - level2\n    - level3"));
}

#[test]
fn list_with_checkbox() {
    insta::assert_snapshot!(parse("- [ ] unchecked\n- [x] checked"));
}

#[test]
fn list_in_headline() {
    insta::assert_snapshot!(parse("* Headline\n- item1\n- item2"));
}

#[test]
fn list_ends_on_blank_line() {
    insta::assert_snapshot!(parse("- item\n\nNot a list"));
}

#[test]
fn list_ends_on_headline() {
    insta::assert_snapshot!(parse("- item\n* Headline"));
}

#[test]
fn plus_operator() {
    insta::assert_snapshot!(parse("+ plus item"));
}

#[test]
fn list_tag() {
    insta::assert_snapshot!(parse("- term :: definition"));
}

#[test]
fn nested_with_text() {
    insta::assert_snapshot!(parse("- item\n  continuation text"));
}

#[test]
fn markup_after_list_exits_list() {
    insta::assert_snapshot!(parse("- item\n+bold+"));
}

#[test]
fn ordered_paren_operator() {
    insta::assert_snapshot!(parse("1) item"));
}

#[test]
fn mixed_type_same_level() {
    insta::assert_snapshot!(parse("- unordered\n1. ordered"));
}

#[test]
fn list_exit_then_headline() {
    insta::assert_snapshot!(parse("- a\n- b\n\n* Headline"));
}

#[test]
fn link_after_list_exits_list() {
    insta::assert_snapshot!(parse("- item\n[[https://example.com]]"));
}

#[test]
fn checkbox_in_list_item() {
    insta::assert_snapshot!(parse("- [x] done task"));
}

#[test]
fn mixed_bullets_at_one_level_stay_one_list() {
    insta::assert_snapshot!(parse("- a\n  - b\n- [X] c\n1. one\n2. two\n"));
}

#[test]
fn checkbox_has_operator_children() {
    insta::assert_snapshot!(parse("- [ ] x\n- [X] y\n- [-] z\n"));
}

fn title_of_first_item(input: &str) -> String {
    let tree = parse(input);
    tree.lines()
        .find(|line| line.trim_start().starts_with("(title"))
        .unwrap_or_default()
        .trim()
        .to_string()
}

#[test]
fn list_tag_uses_last_separator() {
    assert_eq!(
        title_of_first_item("- x :: y :: z"),
        r#"(title [0-13] (operator [0-2] "- ") (listTag [2-9] "x :: y ") (operator [9-11] "::") (text [11-13] " z")))))"#
    );
}

#[test]
fn list_tag_separator_may_end_the_line() {
    assert_eq!(
        title_of_first_item("- a ::\n"),
        r#"(title [0-7] (operator [0-2] "- ") (listTag [2-4] "a ") (operator [4-6] "::") (newLine [6-7] "\n")))))"#
    );
}

#[test]
fn list_tag_needs_whitespace_around_separator() {
    ["- :: v", "- a ::b", "- a::  b"]
        .into_iter()
        .for_each(|input| assert!(!parse(input).contains("listTag"), "{input:?}"));
}

#[test]
fn list_tag_only_in_unordered_item_title() {
    ["1. a :: b", "- a\n  b :: c", "a :: b"]
        .into_iter()
        .for_each(|input| assert!(!parse(input).contains("listTag"), "{input:?}"));
}

#[test]
fn list_tag_follows_bullet_of_its_own_item() {
    let tree = parse("1. a\n- b :: c\n");
    assert!(tree.contains(r#"(listTag [7-9] "b ")"#), "{tree}");
    assert!(!parse("- a\n1. b :: c\n").contains("listTag"));
}

#[test]
fn list_tag_needs_a_name() {
    ["-   :: v", "- [ ]  :: v", "- \t :: v"]
        .into_iter()
        .for_each(|input| assert!(!parse(input).contains("listTag"), "{input:?}"));
}

#[test]
fn list_item_continues_after_one_blank_line() {
    let tree = parse("- a\n\n  b\n");
    assert!(tree.contains("(listItem [0-9]"), "{tree}");
    assert!(
        tree.contains("(section [4-9]\n        (newLine [4-5]"),
        "{tree}"
    );
}

#[test]
fn list_ends_after_two_blank_lines_or_shallow_line() {
    assert!(parse("- a\n\n\n  b\n").contains("(list [0-4]"));
    assert!(parse("- a\n\nb\n").contains("(list [0-4]"));
    assert!(parse("  - a\n\n  b\n").contains("(list [0-6]"));
}

#[test]
fn list_blank_line_closes_lists_nested_deeper_than_next_line() {
    let outer = parse("- a\n  - n\n\n  b\n");
    assert!(outer.contains("(listItem [0-15]"), "{outer}");
    assert!(outer.contains("(list [4-10]"), "{outer}");
    let nested = parse("- a\n  - n\n\n    b\n");
    assert!(nested.contains("(listItem [4-17]"), "{nested}");
}

#[test]
fn list_whitespace_only_line_is_blank() {
    let nested = parse("- a\n  - n\n \n  b\n");
    assert!(nested.contains("(list [4-10]"), "{nested}");
    assert!(nested.contains("(listItem [0-16]"), "{nested}");
    assert!(!nested.contains("(section [10-10]"), "{nested}");
    assert!(parse("- a\n \n \n  b\n").contains("(list [0-6]"));
    assert!(parse("- a\n\t\n  b\n").contains("(listItem [0-10]"));
}

#[test]
fn list_indent_uses_tab_stops() {
    assert!(parse("  - a\n\n\tb\n").contains("(listItem [0-10]"));
    assert!(parse("\t- a\n\n        b\n").contains("(list [0-5]"));
    assert!(parse("\t- a\n\n         b\n").contains("(listItem [0-17]"));
}

#[test]
fn list_dedented_line_continues_the_item_it_is_deeper_than() {
    let tree = parse("- a\n  - n\n  - m\n  b\n- c\n");
    assert!(tree.contains("(list [4-16]"), "{tree}");
    assert!(tree.contains("(listItem [0-20]"), "{tree}");
    let columns = parse("- a\n    - n\n   b\n");
    assert!(columns.contains("(list [4-12]"), "{columns}");
}

#[test]
fn list_line_not_deeper_than_any_bullet_ends_lists() {
    assert!(parse("  - a\n  b\n").contains("(list [0-6]"));
    assert!(parse("- a\n  - n\nb\n").contains("(list [0-10]"));
}

#[test]
fn list_block_body_lines_do_not_end_the_item() {
    let tree = parse("- a\n  #+begin_src js\nx\n  #+end_src\n- b\n");
    assert!(tree.contains("(list [0-39]"), "{tree}");
    assert!(tree.contains("(listItem [0-35]"), "{tree}");
}
