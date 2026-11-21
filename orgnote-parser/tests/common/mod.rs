//! Deterministic Org document generator shared by property-style tests.

pub const SYNTAX_FRAGMENTS: &[&str] = &[
    "* ",
    "** TODO ",
    "[#A] ",
    ":tag:",
    ":тег:",
    "тег:",
    "é:",
    "work:",
    "<2026-11-12 Thu>",
    "[2026-11-12 Thu 10:00]",
    "<2026-",
    "<2026-11-12 Чт 9:00-10:30>",
    "SCHEDULED: ",
    "CLOCK: ",
    ":PROPERTIES:\n",
    ":ID: ",
    ":END:\n",
    ":LOGBOOK:\n",
    "- [ ] ",
    "1. ",
    " :: ",
    "#+TITLE: ",
    "#+begin_src ",
    "#+end_src\n",
    "#+html: ",
    "#+HTML: <b>",
    "| a | ",
    "|---+",
    "[[",
    "]]",
    "][",
    "https://example.invalid/путь.",
    "*",
    "/",
    "_",
    "+",
    "~",
    "=",
    "$",
    "\\alpha",
    "\\begin{x}",
    "\\\\",
    "\n",
    " ",
    "\r\n",
    "{{{",
    "}}}",
    "^{",
    "_{",
    "}",
    "[fn:",
    "src_js{",
    "call_x(",
    ")",
    "<%%(",
    "@@html:",
    "@@",
    "😀",
    "д",
    "日本",
    "é",
    "\u{200d}",
    "\t",
];

pub const GENERATED_DOCUMENTS: u64 = 120;
pub const FRAGMENTS_PER_DOCUMENT: usize = 16;

/// Deterministic pseudo-random sequence, so failures reproduce exactly.
fn next_seed(seed: u64) -> u64 {
    seed.wrapping_mul(6_364_136_223_846_793_005)
        .wrapping_add(1_442_695_040_888_963_407)
}

pub fn generated_document(mut seed: u64, fragments: usize) -> String {
    (0..fragments)
        .map(|_| {
            seed = next_seed(seed);
            SYNTAX_FRAGMENTS[(seed >> 33) as usize % SYNTAX_FRAGMENTS.len()]
        })
        .collect()
}

pub fn char_prefixes(text: &str) -> impl Iterator<Item = &str> {
    text.char_indices()
        .map(|(index, _)| &text[..index])
        .chain(std::iter::once(text))
}
