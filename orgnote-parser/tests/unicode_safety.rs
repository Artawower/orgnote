mod common;

use common::{FRAGMENTS_PER_DOCUMENT, GENERATED_DOCUMENTS, char_prefixes, generated_document};
use orgnote_parser::{meta::timestamp::parse_org_timestamp, parser::parser::Parser};

fn parse_to_end(input: &str) -> usize {
    let mut parser = Parser::new(input);
    while !parser.advance(256) {}
    parser.into_arena().to_json()["end"]
        .as_u64()
        .unwrap_or_default() as usize
}

#[test]
fn headline_with_cyrillic_tag_parses() {
    let input = "* H :работа:\n";
    assert_eq!(parse_to_end(input), input.len());
}

#[test]
fn headline_with_multibyte_tag_before_another_tag_parses() {
    for input in [
        "* H :работа:work:\n",
        "* H :работа:тест:\n",
        "* H :é:work:\n",
    ] {
        assert_eq!(parse_to_end(input), input.len(), "{input:?}");
    }
}

#[test]
fn macro_without_closing_parenthesis_parses() {
    let input = "{{{x(}}}";
    assert_eq!(parse_to_end(input), input.len());
}

#[test]
fn incomplete_date_with_emoji_parses() {
    let input = "<a😀aaaaaaaaa>";
    assert_eq!(parse_to_end(input), input.len());
}

#[test]
fn timestamp_with_cyrillic_repeater_unit_is_rejected() {
    assert!(parse_org_timestamp("<2026-11-12 Thu +1д>").is_none());
}

#[test]
fn generated_unicode_documents_never_panic_while_typing() {
    for seed in 0..GENERATED_DOCUMENTS {
        let document = generated_document(seed, FRAGMENTS_PER_DOCUMENT);
        for prefix in char_prefixes(&document) {
            let parsed = std::panic::catch_unwind(|| parse_to_end(prefix));
            assert!(parsed.is_ok(), "parser panicked on {prefix:?}");
        }
    }
}

#[test]
fn generated_timestamps_never_panic() {
    for seed in 0..GENERATED_DOCUMENTS {
        let document = generated_document(seed, 6);
        for prefix in char_prefixes(&document) {
            let parsed = std::panic::catch_unwind(|| parse_org_timestamp(prefix));
            assert!(parsed.is_ok(), "timestamp parser panicked on {prefix:?}");
        }
    }
}
