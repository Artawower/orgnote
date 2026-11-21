use orgnote_parser::{meta, parser::parser::Parser};
use serde_json::Value;

fn parse_meta(input: &str) -> Value {
    let mut p = Parser::new(input);
    while !p.advance(256) {}
    let mut arena = p.into_arena();
    meta::with_meta_info(&mut arena);
    serde_json::to_value(arena.meta).unwrap()
}

fn parse_superficial(input: &str) -> Value {
    let mut p = Parser::new(input);
    while !p.advance(256) {}
    let mut arena = p.into_arena();
    meta::with_superficial_info(&mut arena);
    serde_json::to_value(arena.meta).unwrap()
}

#[test]
fn meta_basic_keywords() {
    let meta = parse_meta("#+title: My Note\n#+id: abc-123");
    assert_eq!(meta["title"], "My Note");
    assert_eq!(meta["id"], "abc-123");
}

#[test]
fn meta_repeated_filetags_accumulate() {
    let meta = parse_meta("#+FILETAGS: :a:\n#+FILETAGS: :b:a:\n");
    assert_eq!(meta["fileTags"], serde_json::json!(["a", "b", "a"]));
}

#[test]
fn repeated_meta_passes_do_not_duplicate_filetags() {
    let mut parser = Parser::new("#+FILETAGS: :a:\n#+FILETAGS: :b:\n");
    while !parser.advance(256) {}
    let mut arena = parser.into_arena();
    meta::with_meta_info(&mut arena);
    meta::with_meta_info(&mut arena);
    assert_eq!(
        serde_json::to_value(&arena.meta).unwrap()["fileTags"],
        serde_json::json!(["a", "b"])
    );
}

#[test]
fn superficial_repeated_filetags_accumulate() {
    let meta = parse_superficial("#+FILETAGS: :a:\n#+FILETAGS: :b:\n");
    assert_eq!(meta["fileTags"], serde_json::json!(["a", "b"]));
}

#[test]
fn meta_filetags() {
    let meta = parse_meta("#+filetags: :tag1:tag2:");
    assert_eq!(meta["fileTags"], serde_json::json!(["tag1", "tag2"]));
}

#[test]
fn meta_description() {
    let meta = parse_meta("#+description: A brief description");
    assert_eq!(meta["description"], "A brief description");
}

#[test]
fn meta_properties_block() {
    let meta = parse_meta(":PROPERTIES:\n:ID: abc-123\n:TITLE: My Note\n:END:");
    assert_eq!(meta["id"], "abc-123");
    assert_eq!(meta["title"], "My Note");
}

#[test]
fn meta_headings() {
    let meta = parse_meta("* Heading One\n** Sub Heading");
    let headings = meta["headings"].as_array().unwrap();
    assert_eq!(headings[0]["title"], "Heading One");
    assert_eq!(headings[0]["level"], 1);
    assert_eq!(headings[1]["title"], "Sub Heading");
    assert_eq!(headings[1]["level"], 2);
}

#[test]
fn meta_images() {
    let meta = parse_meta("[[./photo.png]]\n[[./banner.jpg]]");
    let images = meta["images"].as_array().unwrap();
    assert_eq!(images.len(), 2);
    assert!(images.iter().any(|v| v == "./photo.png"));
    assert!(images.iter().any(|v| v == "./banner.jpg"));
}

#[test]
fn meta_non_image_link_not_collected() {
    let meta = parse_meta("[[https://example.com]]");
    assert!(meta.get("images").is_none() || meta["images"].is_null());
}

#[test]
fn meta_connected_notes() {
    let meta = parse_meta("[[id:abc-123][My Note]]");
    assert_eq!(meta["connectedNotes"]["abc-123"], "My Note");
}

#[test]
fn meta_connected_notes_no_name() {
    let meta = parse_meta("[[id:abc-123]]");
    assert_eq!(meta["connectedNotes"]["abc-123"], "");
}

#[test]
fn meta_published_boolean() {
    let meta = parse_meta(":PROPERTIES:\n:PUBLISHED: true\n:END:");
    assert_eq!(meta["published"], true);
}

#[test]
fn meta_superficial_only_root_keywords() {
    let input = "#+title: Note\n* H\n#+author: inside-section";
    let meta = parse_superficial(input);
    assert_eq!(meta["title"], "Note");
    // author is inside section — should NOT appear in superficial meta
    let author = meta.get("author");
    assert!(
        author.is_none() || author.unwrap().is_null(),
        "superficial should not collect author inside headline section"
    );
}

#[test]
fn meta_full_doc() {
    let input =
        ":PROPERTIES:\n:ID: doc-id\n:END:\n#+title: Full Doc\n#+filetags: :work:rust:\n* H1\n** H2";
    let meta = parse_meta(input);
    assert_eq!(meta["id"], "doc-id");
    assert_eq!(meta["title"], "Full Doc");
    assert_eq!(meta["fileTags"], serde_json::json!(["work", "rust"]));
    assert_eq!(meta["headings"].as_array().unwrap().len(), 2);
}

#[test]
fn meta_heading_with_markup_title() {
    let meta = parse_meta("* *Bold* Heading");
    let headings = meta["headings"].as_array().unwrap();
    // text "Bold" extracted, operators stripped
    assert!(headings[0]["title"].as_str().unwrap().contains("Bold"));
}

#[test]
fn meta_empty_doc() {
    let meta = parse_meta("");
    // No fields set — meta is essentially empty
    assert!(meta.get("title").is_none() || meta["title"].is_null());
    assert!(meta.get("headings").is_none() || meta["headings"].is_null());
}

#[test]
fn meta_block_keyword_not_collected() {
    let meta = parse_meta("#+begin_src python\ncode\n#+end_src");
    assert!(meta.get("begin_src").is_none() || meta["begin_src"].is_null());
}

#[test]
fn meta_heading_includes_title_attributes() {
    let meta = parse_meta("* TODO [#A] Task :work:rust:\n");
    let heading = &meta["headings"][0];

    assert_eq!(heading["title"], "Task");
    assert_eq!(heading["todoKeyword"], "TODO");
    assert_eq!(heading["priority"], "A");
    assert_eq!(heading["tags"], serde_json::json!(["work", "rust"]));
}

#[test]
fn meta_heading_includes_planning_dates() {
    let input = "* Task\nSCHEDULED: <2024-01-15 Mon 10:30 .+2d> DEADLINE: <2024-01-20 Sat --1d>\n";
    let meta = parse_meta(input);
    let heading = &meta["headings"][0];

    assert_eq!(heading["scheduled"]["date"], "2024-01-15T10:30");
    assert_eq!(heading["scheduled"]["repeater"]["type"], ".+");
    assert_eq!(heading["deadline"]["date"], "2024-01-20");
    assert_eq!(heading["deadline"]["warning"]["type"], "--");
}

#[test]
fn meta_heading_includes_planning_date_range() {
    let input = "* Task\nSCHEDULED: <2024-01-15 Mon>--<2024-01-20 Sat>\n";
    let meta = parse_meta(input);
    let scheduled = &meta["headings"][0]["scheduled"];

    assert_eq!(scheduled["date"], "2024-01-15");
    assert_eq!(scheduled["to"], "2024-01-20");
}

#[test]
fn meta_heading_includes_clocks() {
    let input = "* Task\nCLOCK: [2024-01-15 Mon 10:00]--[2024-01-15 Mon 11:00]\n";
    let meta = parse_meta(input);
    let clock = &meta["headings"][0]["clocks"][0];

    assert_eq!(clock["date"], "2024-01-15T10:00");
    assert_eq!(clock["to"], "2024-01-15T11:00");
}

#[test]
fn planning_keyword_without_date_gets_none() {
    let meta = parse_meta("* H\nSCHEDULED: DEADLINE: <2026-11-12 Thu>\n");
    let heading = &meta["headings"][0];
    assert!(heading["scheduled"].is_null());
    assert_eq!(heading["deadline"]["date"], "2026-11-12");
}

#[test]
fn each_planning_keyword_takes_its_own_date() {
    let meta = parse_meta("* H\nDEADLINE: <2026-11-12 Thu> SCHEDULED: <2026-11-10 Tue>\n");
    let heading = &meta["headings"][0];
    assert_eq!(heading["deadline"]["date"], "2026-11-12");
    assert_eq!(heading["scheduled"]["date"], "2026-11-10");
}

#[test]
fn several_dateless_planning_keywords_leave_date_to_the_last() {
    let meta = parse_meta("* H\nSCHEDULED: DEADLINE: CLOSED: [2026-11-12 Thu]\n");
    let heading = &meta["headings"][0];
    assert!(heading["scheduled"].is_null());
    assert!(heading["deadline"].is_null());
    assert_eq!(heading["closed"]["date"], "2026-11-12");
}

#[test]
fn keyword_line_without_colon_is_no_metadata() {
    let meta = parse_meta("#+BEGIN_SRC\nSome text without end src");
    assert_eq!(meta, serde_json::json!({}));
}

#[test]
fn unclosed_block_body_is_parsed_as_content() {
    let meta = parse_meta("#+begin_src js\ntext *bold* [[a.png]]\n");
    assert_eq!(meta["images"], serde_json::json!(["a.png"]));
}

#[test]
fn drawer_in_unclosed_block_body_keeps_its_context() {
    let meta = parse_meta("#+begin_src js\n:PROPERTIES:\n:ID: a\n:END:\n");
    assert!(meta["id"].is_null());
}

#[test]
fn nested_unclosed_blocks_are_reparsed_once() {
    let input = "#+begin_src js\n".repeat(1000);
    let mut parser = Parser::new(&input);
    while !parser.advance(256) {}
    let json = parser.into_arena().to_json();
    assert_eq!(json["end"].as_u64(), Some(input.len() as u64));
}

#[test]
fn unclosed_blocks_with_distinct_names_parse_in_linear_time() {
    let input = (0..2000)
        .map(|index| format!("#+begin_b{index}\n"))
        .collect::<String>();
    let started = std::time::Instant::now();
    let mut parser = Parser::new(&input);
    while !parser.advance(256) {}
    assert_eq!(
        parser.into_arena().to_json()["end"].as_u64(),
        Some(input.len() as u64)
    );
    assert!(
        started.elapsed() < std::time::Duration::from_secs(2),
        "{:?}",
        started.elapsed()
    );
}

#[test]
fn meta_planning_accepts_localized_day_names() {
    let meta = parse_meta("* TODO a\nSCHEDULED: <2023-01-10 Вт> DEADLINE: <2023-01-12 jeu.>\n");
    let heading = &meta["headings"][0];
    assert_eq!(heading["scheduled"]["date"], "2023-01-10");
    assert_eq!(heading["deadline"]["date"], "2023-01-12");
}

#[test]
fn meta_planning_time_range_sets_to() {
    let meta = parse_meta("* TODO a\nSCHEDULED: <2023-01-10 Tue 9:00-10:30 +1w>\n");
    let scheduled = &meta["headings"][0]["scheduled"];
    assert_eq!(scheduled["date"], "2023-01-10T09:00");
    assert_eq!(scheduled["to"], "2023-01-10T10:30");
    assert_eq!(scheduled["repeater"]["value"], 1);
}

#[test]
fn meta_clock_with_single_digit_hours() {
    let meta = parse_meta(
        "* a\n:LOGBOOK:\nCLOCK: [2023-01-10 Вт 9:05]--[2023-01-10 Вт 10:15] =>  1:10\n:END:\n",
    );
    let clock = &meta["headings"][0]["clocks"][0];
    assert_eq!(clock["date"], "2023-01-10T09:05");
    assert_eq!(clock["to"], "2023-01-10T10:15");
}
