mod common;
#[path = "common/tree.rs"]
mod tree;

use common::{FRAGMENTS_PER_DOCUMENT, GENERATED_DOCUMENTS, char_prefixes, generated_document};
use orgnote_parser::parser::parser::Parser;
use serde_json::Value;
use tree::{leaves, shape};

fn parse_json(input: &str) -> Value {
    let mut parser = Parser::new(input);
    while !parser.advance(256) {}
    parser.into_arena().to_json()
}

fn assert_round_trip(input: &str) {
    let tree = parse_json(input);
    assert_eq!(leaves(&tree), input, "leaves of {input:?}");
    assert_eq!(
        tree["end"].as_u64(),
        Some(input.len() as u64),
        "root end of {input:?}"
    );
}

#[test]
fn unclosed_underscore_after_word_is_kept_once() {
    ["n_", "n_\n", "n_ x", "n__", "n_{", "n_\nx"]
        .into_iter()
        .for_each(assert_round_trip);
}

#[test]
fn raw_link_trailing_punctuation_stays_in_tree() {
    let tree = parse_json("https://example.invalid/path.\n");
    assert_eq!(tree["children"][0]["children"][0]["type"], "rawLink");
    assert_eq!(
        tree["children"][0]["children"][0]["value"],
        "https://example.invalid/path"
    );
    assert_eq!(tree["children"][0]["children"][1]["value"], ".");
    [
        "https://example.invalid/path.\n",
        "see https://example.invalid/a, b\n",
        "https://example.invalid/?!\n",
        "www.example.invalid.\n",
        "ftp.example.invalid?!\n",
    ]
    .into_iter()
    .for_each(assert_round_trip);
}

#[test]
fn minimal_generated_failures_round_trip() {
    [
        " +",
        "#+begin_src * ",
        "#+begin_src 2 ",
        "#+begin_src | ",
        "*\t",
        "-\r",
        "@@D:\n@@",
        "@@S:\n@@",
        "call_x(",
        "l_xг",
        "src_s{",
        "|| ",
        "~c\n\t",
        "#+begin_src js\n#+foo\nbar\n#+end_src\n",
        "#+begin_src js\n#+",
        "#+begin:\n#+",
        "| *|-",
        "|-+|a",
        "| _| ",
        "|_c\n",
        "$_src_s{}",
        "l_call_x()",
        "call_x()[\n]",
        "* \nCLOCK",
        "* \nCLOCK:[] ",
        "* \nSCHEDULED:[] ",
        "* \nSCHEDULED:*[2026-11-12 10:00]<",
        "- \n \n\n\t",
        "- \n \nc\n1. ",
        "1. \n\t\n:\n1. ",
        ":\t",
        "*1. h",
        " - ",
        ". ",
        "*  H\n",
        "- \tx\n",
        "-----  \n",
        "- [X] done\n",
        "*[ ]",
        "x +*w*+ y",
        "$a$ \\(b\\) $$c$$",
        "#+TITLE:   T  \n",
        "#  two\n",
    ]
    .into_iter()
    .for_each(assert_round_trip);
}

#[test]
fn generated_documents_round_trip_while_typing() {
    for seed in 0..GENERATED_DOCUMENTS {
        let document = generated_document(seed, FRAGMENTS_PER_DOCUMENT);
        char_prefixes(&document).for_each(assert_round_trip);
    }
}

fn block_body_text(input: &str) -> Value {
    let tree = parse_json(input);
    let block = &tree["children"][0];
    let body = block["children"]
        .as_array()
        .into_iter()
        .flatten()
        .find(|child| child["type"] == "blockBody")
        .cloned()
        .unwrap_or_default();
    serde_json::json!({ "block": block["type"], "end": block["end"], "body": leaves(&body) })
}

#[test]
fn keyword_lines_inside_blocks_stay_body_text() {
    assert_eq!(
        block_body_text("#+begin_src js\n#+CALL: foo()\n#+end_src\n"),
        serde_json::json!({ "block": "srcBlock", "end": 38, "body": "#+CALL: foo()" })
    );
    assert_eq!(
        block_body_text("#+begin_src org\n#+begin_quote\nx\n#+end_quote\n#+end_src\n"),
        serde_json::json!({ "block": "srcBlock", "end": 53, "body": "#+begin_quote\nx\n#+end_quote" })
    );
}

#[test]
fn list_bullets_accept_a_tab() {
    for (input, ordered) in [
        ("-\titem\n", false),
        ("1.\titem\n", true),
        ("2)\tx\n", true),
    ] {
        let list = &parse_json(input)["children"][0];
        assert_eq!(list["type"], "list", "{input:?}");
        assert_eq!(list["ordered"], ordered, "{input:?}");
        assert_round_trip(input);
    }
}

#[test]
fn export_snippet_may_span_lines() {
    let input = "text @@html:<b>\nhi</b>@@ end\n";
    assert_eq!(
        shape(&parse_json(input)),
        r#"root[0-29](text[0-5]"text " exportSnippet[5-24](operator[5-7]"@@" text[7-11]"html" operator[11-12]":" text[12-22]"<b>\nhi</b>" operator[22-24]"@@") text[24-28]" end" newLine[28-29]"\n")"#
    );
    assert_round_trip(input);
}

#[test]
fn html_keywords_round_trip() {
    [
        "#+html: <b>x</b>",
        "#+html: <b>x</b>\n#+HTML: <i>y</i>\r\ntext",
        "* h\n  #+html: <b>x</b>\n\n#+html:\n",
        "- item\n  #+html: <br>\n",
    ]
    .into_iter()
    .for_each(assert_round_trip);
}

#[test]
fn list_blank_lines_round_trip() {
    [
        "- a\n \n  b\n",
        "- a\n  - n\n \n  b\n",
        "- a\n\t\n\tb\r\n",
        "- a\n \n \n  b",
        "  - a\n\n\tb",
    ]
    .into_iter()
    .for_each(assert_round_trip);
}

#[test]
fn list_dedent_round_trip() {
    [
        "- a\n  - n\n  b\n",
        "- a\n    - n\n   b",
        "  - a\n  b\n",
        "- a\n  #+begin_src js\nx\n  #+end_src\n- b\n",
        "- a\n\t- n\n  b\n",
    ]
    .into_iter()
    .for_each(assert_round_trip);
}
