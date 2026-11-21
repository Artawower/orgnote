use insta::assert_debug_snapshot;
use orgnote_parser::tokenizer::tokenizer::Tokenizer;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tokenize_headline() {
        let tokenizer = Tokenizer::new("* Hello world", 0);

        let tokens: Vec<_> = tokenizer.collect();

        assert_debug_snapshot!(tokens, @r#"
        [
            Token {
                kind: Star,
                start: 0,
                end: 1,
                text: "*",
            },
            Token {
                kind: Whitespace,
                start: 1,
                end: 2,
                text: " ",
            },
            Token {
                kind: Text,
                start: 2,
                end: 7,
                text: "Hello",
            },
            Token {
                kind: Whitespace,
                start: 7,
                end: 8,
                text: " ",
            },
            Token {
                kind: Text,
                start: 8,
                end: 13,
                text: "world",
            },
        ]
        "#);
    }

    #[test]
    fn tokenize_multiple_headline() {
        let tokenizer = Tokenizer::new("*** Nested headline", 0);

        let tokens: Vec<_> = tokenizer.collect();

        assert_debug_snapshot!(tokens, @r#"
        [
            Token {
                kind: Star,
                start: 0,
                end: 1,
                text: "*",
            },
            Token {
                kind: Star,
                start: 1,
                end: 2,
                text: "*",
            },
            Token {
                kind: Star,
                start: 2,
                end: 3,
                text: "*",
            },
            Token {
                kind: Whitespace,
                start: 3,
                end: 4,
                text: " ",
            },
            Token {
                kind: Text,
                start: 4,
                end: 10,
                text: "Nested",
            },
            Token {
                kind: Whitespace,
                start: 10,
                end: 11,
                text: " ",
            },
            Token {
                kind: Text,
                start: 11,
                end: 19,
                text: "headline",
            },
        ]
        "#);
    }

    #[test]
    fn tokenize_headline_in_the_middle() {
        let tokenizer = Tokenizer::new(
            r#"Some simple text
*** Nested headline"#,
            0,
        );
        let tokens: Vec<_> = tokenizer.collect();

        assert_debug_snapshot!(tokens, @r#"
        [
            Token {
                kind: Text,
                start: 0,
                end: 4,
                text: "Some",
            },
            Token {
                kind: Whitespace,
                start: 4,
                end: 5,
                text: " ",
            },
            Token {
                kind: Text,
                start: 5,
                end: 11,
                text: "simple",
            },
            Token {
                kind: Whitespace,
                start: 11,
                end: 12,
                text: " ",
            },
            Token {
                kind: Text,
                start: 12,
                end: 16,
                text: "text",
            },
            Token {
                kind: NewLine,
                start: 16,
                end: 17,
                text: "\n",
            },
            Token {
                kind: Star,
                start: 17,
                end: 18,
                text: "*",
            },
            Token {
                kind: Star,
                start: 18,
                end: 19,
                text: "*",
            },
            Token {
                kind: Star,
                start: 19,
                end: 20,
                text: "*",
            },
            Token {
                kind: Whitespace,
                start: 20,
                end: 21,
                text: " ",
            },
            Token {
                kind: Text,
                start: 21,
                end: 27,
                text: "Nested",
            },
            Token {
                kind: Whitespace,
                start: 27,
                end: 28,
                text: " ",
            },
            Token {
                kind: Text,
                start: 28,
                end: 36,
                text: "headline",
            },
        ]
        "#);
    }

    #[test]
    fn tokenize_simple_text() {
        let tokenizer = Tokenizer::new(r#"*Not a heading"#, 0);
        let tokens: Vec<_> = tokenizer.collect();

        assert_debug_snapshot!(tokens, @r#"
        [
            Token {
                kind: Star,
                start: 0,
                end: 1,
                text: "*",
            },
            Token {
                kind: Text,
                start: 1,
                end: 4,
                text: "Not",
            },
            Token {
                kind: Whitespace,
                start: 4,
                end: 5,
                text: " ",
            },
            Token {
                kind: Text,
                start: 5,
                end: 6,
                text: "a",
            },
            Token {
                kind: Whitespace,
                start: 6,
                end: 7,
                text: " ",
            },
            Token {
                kind: Text,
                start: 7,
                end: 14,
                text: "heading",
            },
        ]
        "#);
    }
}
