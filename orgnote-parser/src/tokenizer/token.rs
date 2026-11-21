use serde::Serialize;
use tsify_next::Tsify;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Tsify)]
#[tsify(into_wasm_abi)]
pub enum TokenKind {
    Text,
    Whitespace,
    NewLine,

    Star,
    Slash,
    Underscore,
    Equal,
    Tilde,
    Plus,
    Dash,
    Backslash,
    Pipe,
    Hash,
    Colon,
    Dollar,

    OpenBracket,
    CloseBracket,
    OpenParen,
    CloseParen,
    OpenBrace,
    CloseBrace,
    AngleOpen,
    AngleClose,

    At,
    Caret,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Tsify)]
#[tsify(into_wasm_abi)]
pub struct Token {
    pub kind: TokenKind,
    pub start: usize,
    pub end: usize,
    pub text: String,
}

impl Token {
    pub fn new(token_kind: TokenKind, start: usize, end: usize, text: String) -> Self {
        Self {
            kind: token_kind,
            start,
            end,
            text,
        }
    }
}
