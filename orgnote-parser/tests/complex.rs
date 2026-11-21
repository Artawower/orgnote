//! Complex org document tests extracted once from the JS parser specs.
//! Inputs that contain real notes are excluded.

use orgnote_parser::parser::parser::Parser;

fn parse(input: &str) -> String {
    let mut p = Parser::new(input);
    while !p.advance(256) {}
    p.into_arena().to_sexp()
}

// Should parse nested text formatters

#[test]
fn should_parse_nested_text_formatters() {
    insta::assert_snapshot!(parse(r"* Hello +*world*+"));
}

// Should parse multiple opened brackets with text as simple text

#[test]
fn should_parse_multiple_opened_brackets_with_text_as_simple_te() {
    insta::assert_snapshot!(parse(r"Hello [<+*-_world"));
}

// Should parse nested formatted text

#[test]
fn should_parse_nested_formatted_text() {
    insta::assert_snapshot!(parse(r"*Hello +big /world/+*"));
}

// Should parse complex file from real world

#[test]
fn should_parse_complex_file_from_real_world() {
    insta::assert_snapshot!(parse(r"| +      | 2  |"));
}

// Should parse complex example from real world

#[test]
fn should_parse_complex_example_from_real_world() {
    insta::assert_snapshot!(parse(
        r"
#+begin_src python
return [f'{*}', '*']
#+end_src

"
    ));
}

// Should correct parse string with multiple nested bracket operators

#[test]
fn should_correct_parse_string_with_multiple_nested_bracket_ope() {
    insta::assert_snapshot!(parse(r"[f'{*}', '*']"));
}

// Should parse complex example from the real world! 2

#[test]
fn should_parse_complex_example_from_the_real_world_2() {
    insta::assert_snapshot!(parse(
        r"**** Примеры
#+BEGIN_SRC yaml
affinity:
  - matchExpression:
 #+END_SRC

 #+BEGIN_SRC yaml
affinity:
      - weight: 1
#+END_SRC
**** Пример
"
    ));
}

// Should parse src block after raw link!

#[test]
fn should_parse_src_block_after_raw_link() {
    insta::assert_snapshot!(parse(
        r"https://google.com/qwe/qwe/

#+BEGIN_SRC js
console.log(1)
#+END_SRC"
    ));
}

// Should parse sample 4

#[test]
fn should_parse_sample_4() {
    insta::assert_snapshot!(parse(
        r"The consequence is that CLS dislocation grid can get denser only up to a certain point (strain\approx{}b/2h). Larger strains will make N=2 pile-up more favourable than N=1 CLS"
    ));
}

// Should parse complex markup

#[test]
fn should_parse_complex_markup() {
    insta::assert_snapshot!(parse(
        r#"~find . -name '*.mp3' | while read path; do mid3iconv -eCP1251 --remove-vl "$path"; done~"#
    ));
}
