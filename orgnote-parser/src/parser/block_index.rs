use std::collections::HashMap;

/// Where blocks can close, built once from the source: `#+end_NAME` lines
/// (names as `keyword` reads them) and headline starts, which force-close
/// open blocks. Lets the parser decide at `#+begin_` whether the block
/// closes, without rescanning the rest of the document per block.
pub struct BlockIndex {
    ends: HashMap<String, Vec<usize>>,
    headlines: Vec<usize>,
    input_len: usize,
}

impl BlockIndex {
    pub fn new(input: &str) -> Self {
        let mut index = BlockIndex {
            ends: HashMap::new(),
            headlines: Vec::new(),
            input_len: input.len(),
        };
        let mut offset = 0;
        for line in input.split_inclusive('\n') {
            index.add_line(line, offset);
            offset += line.len();
        }
        index
    }

    fn add_line(&mut self, line: &str, offset: usize) {
        if is_headline(line) {
            self.headlines.push(offset);
            return;
        }
        if let Some(name) = end_name(line) {
            self.ends.entry(name).or_default().push(offset);
        }
    }

    /// True when a `#+end_NAME` follows `from` before the next headline.
    pub fn has_closing(&self, name: &str, from: usize) -> bool {
        let next_headline = self
            .headlines
            .get(self.headlines.partition_point(|&start| start <= from))
            .copied()
            .unwrap_or(self.input_len);
        self.ends.get(name).is_some_and(|ends| {
            ends.get(ends.partition_point(|&start| start <= from))
                .is_some_and(|&end| end < next_headline)
        })
    }
}

pub(crate) fn is_headline(line: &str) -> bool {
    let stars = line.len() - line.trim_start_matches('*').len();
    stars > 0 && line[stars..].starts_with(' ')
}

/// `#+end_src` → `src`, `#+END:` → `:` (indent allowed), as `keyword` names them.
fn end_name(line: &str) -> Option<String> {
    let lower = line.trim_start().to_lowercase();
    let rest = lower.strip_prefix("#+")?.trim_start();
    if rest.trim_end() == "end:" {
        return Some(":".to_string());
    }
    let name = rest.strip_prefix("end_")?.split_whitespace().next()?;
    Some(name.to_string())
}
