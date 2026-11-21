#[path = "common/tree.rs"]
mod tree;

use orgnote_parser::parser::parser::Parser;
use serde_json::{Value, json};
use tree::{leaves, shape};

fn parse_json(input: &str) -> Value {
    let mut parser = Parser::new(input);
    while !parser.advance(256) {}
    parser.into_arena().to_json()
}

#[test]
fn header_arguments_are_block_properties() {
    let input = "#+begin_src js :tangle no :results output\nx\n#+end_src\n";
    let tree = parse_json(input);
    assert_eq!(
        shape(&tree),
        r##"root[0-54](srcBlock[0-53](blockHeader[0-41](keyword[0-15](text[0-12]"#+begin_src " srcLanguage[12-15]"js ") blockProperty[15-26](text[15-22]":tangle" text[22-26]" no ") blockProperty[26-41](text[26-34]":results" text[34-41]" output")) newLine[41-42]"\n" blockBody[42-43](text[42-43]"x") newLine[43-44]"\n" blockFooter[44-53](keyword[44-53](text[44-53]"#+end_src"))) newLine[53-54]"\n")"##
    );
    let block = &tree["children"][0];
    assert_eq!(block["properties"], json!({ "language": "js" }));
    assert_eq!(
        block["children"][0]["children"][0]["properties"],
        json!({ "language": "js" })
    );
    assert_eq!(leaves(&tree), input);
}

#[test]
fn indented_block_in_headline_keeps_indents_in_header_and_footer() {
    let input = "* H\n  #+begin_src js\n  x\n  #+end_src\n";
    assert_eq!(
        shape(&parse_json(input)),
        r##"root[0-37](headline[0-37](title[0-4](operator[0-2]"* " text[2-3]"H" newLine[3-4]"\n") section[4-37](srcBlock[4-36](blockHeader[4-20](indent[4-6]"  " keyword[6-20](text[6-18]"#+begin_src " srcLanguage[18-20]"js")) newLine[20-21]"\n" blockBody[21-25](text[21-25]"  x\n") blockFooter[25-36](indent[25-27]"  " keyword[27-36](text[27-36]"#+end_src"))) newLine[36-37]"\n")))"##
    );
}

#[test]
fn indented_block_in_list_item_is_recognized() {
    let input = "- item\n  #+begin_src js\n  x\n  #+end_src\n";
    assert_eq!(
        shape(&parse_json(input)),
        r##"root[0-40](list[0-40](listItem[0-40](title[0-7](operator[0-2]"- " text[2-6]"item" newLine[6-7]"\n") section[7-40](srcBlock[7-39](blockHeader[7-23](indent[7-9]"  " keyword[9-23](text[9-21]"#+begin_src " srcLanguage[21-23]"js")) newLine[23-24]"\n" blockBody[24-28](text[24-28]"  x\n") blockFooter[28-39](indent[28-30]"  " keyword[30-39](text[30-39]"#+end_src"))) newLine[39-40]"\n"))))"##
    );
}

#[test]
fn src_header_with_tabs_and_unicode_spaces_round_trips() {
    for input in [
        "#+begin_src\tjs\t:var\tfoo\n#+end_src\n",
        "#+begin_src\u{a0}js\n#+end_src\n",
        "#+begin_src\u{2003}js\n#+end_src\n",
        "#+BEGIN_SRC İ\nx\n#+END_SRC\n",
    ] {
        let tree = parse_json(input);
        assert_eq!(leaves(&tree), input, "{input:?}");
        assert_eq!(tree["end"].as_u64(), Some(input.len() as u64), "{input:?}");
    }
}
