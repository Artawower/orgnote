#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct PositionBoundary {
    byte: usize,
    utf16: usize,
}

#[derive(Debug, Clone)]
pub struct PositionMap {
    boundaries: Vec<PositionBoundary>,
}

impl PositionMap {
    pub fn new() -> Self {
        Self {
            boundaries: vec![PositionBoundary { byte: 0, utf16: 0 }],
        }
    }

    pub fn from_text(text: &str) -> Self {
        let mut positions = Self::new();
        positions.extend(text, 0);
        positions
    }

    pub fn extend(&mut self, text: &str, byte_start: usize) {
        // Lines read again after a parser rewind are already mapped.
        if self
            .boundaries
            .last()
            .is_some_and(|last| last.byte > byte_start)
        {
            return;
        }
        let mut utf16 = self.boundaries.last().map_or(0, |position| position.utf16);
        for (offset, character) in text.char_indices() {
            utf16 += character.len_utf16();
            self.boundaries.push(PositionBoundary {
                byte: byte_start + offset + character.len_utf8(),
                utf16,
            });
        }
    }

    pub fn byte_to_utf16(&self, byte: usize) -> usize {
        let index = self
            .boundaries
            .partition_point(|position| position.byte <= byte)
            .saturating_sub(1);
        self.boundaries[index].utf16
    }

    pub fn utf16_to_byte(&self, utf16: usize) -> usize {
        let index = self
            .boundaries
            .partition_point(|position| position.utf16 <= utf16)
            .saturating_sub(1);
        self.boundaries[index].byte
    }

    pub fn byte_offset_for_utf16(text: &str, target: usize) -> usize {
        let mut utf16 = 0;
        for (byte, character) in text.char_indices() {
            if utf16 >= target {
                return byte;
            }
            utf16 += character.len_utf16();
            if utf16 >= target {
                return byte + character.len_utf8();
            }
        }
        text.len()
    }
}

impl Default for PositionMap {
    fn default() -> Self {
        Self::new()
    }
}

#[cfg(test)]
mod tests {
    use super::PositionMap;

    #[test]
    fn maps_utf8_bytes_to_utf16_code_units() {
        let positions = PositionMap::from_text("aЖ😀z");

        assert_eq!(positions.byte_to_utf16(0), 0);
        assert_eq!(positions.byte_to_utf16(1), 1);
        assert_eq!(positions.byte_to_utf16(3), 2);
        assert_eq!(positions.byte_to_utf16(7), 4);
        assert_eq!(positions.byte_to_utf16(8), 5);
    }

    #[test]
    fn maps_utf16_code_units_to_utf8_bytes() {
        let positions = PositionMap::from_text("aЖ😀z");

        assert_eq!(positions.utf16_to_byte(0), 0);
        assert_eq!(positions.utf16_to_byte(1), 1);
        assert_eq!(positions.utf16_to_byte(2), 3);
        assert_eq!(positions.utf16_to_byte(4), 7);
        assert_eq!(positions.utf16_to_byte(5), 8);
    }
}
