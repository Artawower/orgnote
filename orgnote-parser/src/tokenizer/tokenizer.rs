use super::token::{Token, TokenKind};

pub struct Tokenizer<'a> {
    content: &'a str,
    chars: Vec<(usize, char)>,
    pos: usize,
}

impl<'a> Tokenizer<'a> {
    pub fn new(content: &'a str, pos: usize) -> Self {
        Self {
            content,
            chars: content.char_indices().collect(),
            pos,
        }
    }

    fn peek(&self) -> Option<char> {
        self.chars.get(self.pos).map(|&(_, c)| c)
    }

    fn byte_offset(&self) -> usize {
        self.chars
            .get(self.pos)
            .map(|&(offset, _)| offset)
            .unwrap_or(self.content.len())
    }

    fn advance(&mut self) {
        self.pos += 1;
    }

    fn consume_while(&mut self, pred: impl Fn(char) -> bool) {
        while self.peek().is_some_and(&pred) {
            self.advance();
        }
    }

    fn make_token(&self, kind: TokenKind, start_pos: usize) -> Token {
        let byte_start = self.chars[start_pos].0;
        let byte_end = self.byte_offset();
        Token::new(
            kind,
            byte_start,
            byte_end,
            self.content[byte_start..byte_end].to_string(),
        )
    }

    fn read_single(&mut self, kind: TokenKind) -> Token {
        let start = self.pos;
        self.advance();
        self.make_token(kind, start)
    }

    fn read_whitespace(&mut self) -> Token {
        let start = self.pos;
        self.consume_while(|c| c.is_whitespace() && c != '\n');
        self.make_token(TokenKind::Whitespace, start)
    }

    fn read_text(&mut self) -> Token {
        let start = self.pos;
        self.consume_while(|c| !c.is_whitespace() && !is_special(c));
        self.make_token(TokenKind::Text, start)
    }
}

fn is_special(c: char) -> bool {
    matches!(
        c,
        '*' | '/'
            | '_'
            | '='
            | '~'
            | '+'
            | '-'
            | '\\'
            | '|'
            | '#'
            | ':'
            | '$'
            | '['
            | ']'
            | '('
            | ')'
            | '{'
            | '}'
            | '<'
            | '>'
            | '@'
            | '^'
    )
}

fn special_kind(c: char) -> TokenKind {
    match c {
        '*' => TokenKind::Star,
        '/' => TokenKind::Slash,
        '_' => TokenKind::Underscore,
        '=' => TokenKind::Equal,
        '~' => TokenKind::Tilde,
        '+' => TokenKind::Plus,
        '-' => TokenKind::Dash,
        '\\' => TokenKind::Backslash,
        '|' => TokenKind::Pipe,
        '#' => TokenKind::Hash,
        ':' => TokenKind::Colon,
        '$' => TokenKind::Dollar,
        '[' => TokenKind::OpenBracket,
        ']' => TokenKind::CloseBracket,
        '(' => TokenKind::OpenParen,
        ')' => TokenKind::CloseParen,
        '{' => TokenKind::OpenBrace,
        '}' => TokenKind::CloseBrace,
        '<' => TokenKind::AngleOpen,
        '>' => TokenKind::AngleClose,
        '@' => TokenKind::At,
        '^' => TokenKind::Caret,
        _ => unreachable!(),
    }
}

impl<'a> Iterator for Tokenizer<'a> {
    type Item = Token;

    fn next(&mut self) -> Option<Self::Item> {
        let c = self.peek()?;

        let token = match c {
            '\n' => self.read_single(TokenKind::NewLine),
            c if c.is_whitespace() => self.read_whitespace(),
            c if is_special(c) => self.read_single(special_kind(c)),
            _ => self.read_text(),
        };

        Some(token)
    }
}
