use criterion::{Criterion, criterion_group, criterion_main};
use orgnote_parser::parser::parser::Parser;

fn parse_document(input: &str) {
    let mut parser = Parser::new(input);
    while !parser.advance(256) {}
    criterion::black_box(parser.into_arena());
}

fn synthetic_document(headlines: usize) -> String {
    (0..headlines)
        .map(|index| {
            format!(
                "* TODO [#A] Task {index} :work:rust:\nSCHEDULED: <2026-01-01 Thu +1d>\nParagraph with *bold* and [[id:{index}][note]].\n\n"
            )
        })
        .collect()
}

fn bench_parse_30k(c: &mut Criterion) {
    let input = synthetic_document(7_500);
    c.bench_function("parse_30k_lines", |bencher| {
        bencher.iter(|| parse_document(&input))
    });
}

fn bench_parse_synthetic(c: &mut Criterion) {
    let input = synthetic_document(1_000);
    c.bench_function("parse_1000_headlines", |bencher| {
        bencher.iter(|| parse_document(&input))
    });
}

criterion_group!(benches, bench_parse_30k, bench_parse_synthetic);
criterion_main!(benches);
