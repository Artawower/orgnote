use orgnote_parser::parser::parser::Parser;
use std::time::{Duration, Instant};

const SHORT_LINE_WORDS: usize = 1_000;
const LONG_LINE_FACTOR: usize = 8;
const MAX_TIME_RATIO_FOR_LINEAR: u32 = 3 * LONG_LINE_FACTOR as u32;
const RUNS: usize = 3;

fn single_line(words: usize) -> String {
    let line: String = (0..words)
        .map(|index| format!("word *b{index}* [[https://example.com][l{index}]] [fn:{index}] "))
        .collect();
    format!("{line}\n")
}

fn fastest_parse(input: &str) -> Duration {
    (0..RUNS)
        .map(|_| {
            let start = Instant::now();
            let mut parser = Parser::new(input);
            while !parser.advance(256) {}
            start.elapsed()
        })
        .min()
        .unwrap_or_default()
}

#[test]
fn parse_time_of_a_single_line_grows_linearly_with_its_length() {
    let short = fastest_parse(&single_line(SHORT_LINE_WORDS));
    let long = fastest_parse(&single_line(SHORT_LINE_WORDS * LONG_LINE_FACTOR));

    assert!(
        long < short * MAX_TIME_RATIO_FOR_LINEAR,
        "short {short:?}, long {long:?}"
    );
}
