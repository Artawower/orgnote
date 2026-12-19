use super::types::{OrgDate, OrgRepeater};

const REPEATER_OPERATORS: &[&str] = &["++", ".+", "+"];
const WARNING_OPERATORS: &[&str] = &["--", "-"];
const RANGE_SEPARATOR: &str = "--";
const MARK_UNITS: &[char] = &['h', 'd', 'w', 'm', 'y'];
/// Characters a day name cannot contain, as in Emacs `org-ts-regexp`.
const DAY_NAME_EXCLUDED: &[char] = &['+', '-', ']', '>'];

/// One Org timestamp, per Org Syntax: `<DATE DAYNAME? TIME(-TIME)? MARK*>` or
/// the same in `[…]`. The day name may be in any language; times are `H:MM`.
#[derive(Debug, PartialEq, Eq)]
struct Timestamp<'a> {
    active: bool,
    date: &'a str,
    start_time: Option<String>,
    end_time: Option<String>,
    marks: Vec<&'a str>,
}

/// True when `raw` is one whole timestamp. The tree and the metadata share
/// this rule, so every `date` node has metadata.
pub fn is_org_timestamp(raw: &str) -> bool {
    parse_timestamp(raw).is_some()
}

pub fn parse_org_timestamp(raw: &str) -> Option<OrgDate> {
    let raw = raw.trim();
    let Some((start, end)) = split_range(raw) else {
        return parse_single_timestamp(raw);
    };
    let start = parse_single_timestamp(start)?;
    let end = parse_single_timestamp(end)?;
    Some(OrgDate {
        to: Some(end.date),
        ..start
    })
}

fn split_range(raw: &str) -> Option<(&str, &str)> {
    raw.match_indices(RANGE_SEPARATOR)
        .map(|(index, separator)| (&raw[..index], &raw[index + separator.len()..]))
        .find(|(start, end)| start.ends_with(['>', ']']) && end.starts_with(['<', '[']))
}

fn parse_single_timestamp(raw: &str) -> Option<OrgDate> {
    let timestamp = parse_timestamp(raw)?;
    let with_time = |time: &str| format!("{}T{time}", timestamp.date);
    Some(OrgDate {
        date: timestamp
            .start_time
            .as_deref()
            .map_or_else(|| timestamp.date.to_string(), with_time),
        active: timestamp.active,
        has_time: timestamp.start_time.is_some(),
        to: timestamp.end_time.as_deref().map(with_time),
        repeater: find_marker(&timestamp.marks, REPEATER_OPERATORS),
        warning: find_marker(&timestamp.marks, WARNING_OPERATORS),
        start: 0,
        end: 0,
    })
}

fn parse_timestamp(raw: &str) -> Option<Timestamp<'_>> {
    let active = valid_delimiters(raw)?;
    let inner = &raw[1..raw.len() - 1];
    if inner.contains(['\n', '\r']) {
        return None;
    }
    let mut parts = inner.split_whitespace().peekable();
    let date = parts
        .next()
        .filter(|_| !inner.starts_with(char::is_whitespace));
    let date = date.filter(|date| is_date(date))?;
    parts.next_if(|part| is_day_name(part));
    let times = parts.next_if(|part| parse_times(part).is_some());
    let (start_time, end_time) = times.and_then(parse_times).unzip();
    let marks = parts.collect::<Vec<_>>();
    if !marks.iter().all(|mark| is_mark(mark)) {
        return None;
    }
    Some(Timestamp {
        active,
        date,
        start_time,
        end_time: end_time.flatten(),
        marks,
    })
}

fn valid_delimiters(timestamp: &str) -> Option<bool> {
    match (timestamp.as_bytes().first(), timestamp.as_bytes().last()) {
        (Some(b'<'), Some(b'>')) => Some(true),
        (Some(b'['), Some(b']')) => Some(false),
        _ => None,
    }
}

fn is_date(value: &str) -> bool {
    let bytes = value.as_bytes();
    value.len() == 10
        && bytes.get(4) == Some(&b'-')
        && bytes.get(7) == Some(&b'-')
        && bytes
            .iter()
            .enumerate()
            .all(|(index, byte)| matches!(index, 4 | 7) || byte.is_ascii_digit())
}

fn is_day_name(value: &str) -> bool {
    value
        .chars()
        .all(|c| !c.is_ascii_digit() && !DAY_NAME_EXCLUDED.contains(&c))
}

/// `H:MM` or `H:MM-H:MM`, normalized to `HH:MM`.
fn parse_times(value: &str) -> Option<(String, Option<String>)> {
    let Some((start, end)) = value.split_once('-') else {
        return Some((normalize_time(value)?, None));
    };
    Some((normalize_time(start)?, Some(normalize_time(end)?)))
}

fn normalize_time(value: &str) -> Option<String> {
    let (hours, minutes) = value.split_once(':')?;
    let digits = |part: &str| part.bytes().all(|byte| byte.is_ascii_digit());
    let valid = matches!(hours.len(), 1 | 2) && minutes.len() == 2;
    (valid && digits(hours) && digits(minutes)).then(|| format!("{hours:0>2}:{minutes}"))
}

fn is_mark(value: &str) -> bool {
    REPEATER_OPERATORS
        .iter()
        .chain(WARNING_OPERATORS)
        .any(|operator| parse_marker(value, operator).is_some())
}

fn find_marker(parts: &[&str], operators: &[&str]) -> Option<OrgRepeater> {
    parts.iter().find_map(|part| {
        operators
            .iter()
            .find_map(|operator| parse_marker(part, operator))
    })
}

fn parse_marker(value: &str, operator: &str) -> Option<OrgRepeater> {
    let remainder = value.strip_prefix(operator)?;
    let (unit_start, unit) = remainder.char_indices().last()?;
    let digits = &remainder[..unit_start];
    if digits.is_empty() || !digits.bytes().all(|byte| byte.is_ascii_digit()) {
        return None;
    }
    if !MARK_UNITS.contains(&unit) {
        return None;
    }
    Some(OrgRepeater {
        repeater_type: operator.to_string(),
        value: digits.parse().ok()?,
        unit: unit.to_string(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn active_date() {
        let parsed = parse_org_timestamp("<2024-01-15 Mon>");
        assert_eq!(parsed.as_ref().map(|date| date.active), Some(true));
        assert_eq!(
            parsed.as_ref().map(|date| date.date.as_str()),
            Some("2024-01-15")
        );
        assert_eq!(parsed.map(|date| date.has_time), Some(false));
    }

    #[test]
    fn inactive_with_time() {
        let parsed = parse_org_timestamp("[2024-01-15 Mon 14:30]");
        assert_eq!(parsed.as_ref().map(|date| date.active), Some(false));
        assert_eq!(
            parsed.as_ref().map(|date| date.date.as_str()),
            Some("2024-01-15T14:30")
        );
        assert_eq!(parsed.map(|date| date.has_time), Some(true));
    }

    #[test]
    fn repeater_and_warning() {
        let parsed = parse_org_timestamp("<2024-01-15 Mon 14:30 .+2d -1w>");
        assert_eq!(
            parsed
                .as_ref()
                .and_then(|date| date.repeater.as_ref())
                .map(|repeater| repeater.repeater_type.as_str()),
            Some(".+")
        );
        assert_eq!(
            parsed
                .and_then(|date| date.warning)
                .map(|warning| warning.value),
            Some(1)
        );
    }

    #[test]
    fn date_range_takes_the_end_from_the_second_timestamp() {
        let parsed = parse_org_timestamp("<2024-01-15 Mon>--<2024-01-17 Wed>");
        assert_eq!(
            parsed.as_ref().map(|date| date.date.as_str()),
            Some("2024-01-15")
        );
        assert_eq!(
            parsed.and_then(|date| date.to),
            Some("2024-01-17".to_string())
        );
    }

    #[test]
    fn date_range_keeps_the_time_of_each_end() {
        let parsed = parse_org_timestamp("<2024-01-15 Mon>--<2024-01-16 Tue 15:45>");
        assert_eq!(parsed.as_ref().map(|date| date.has_time), Some(false));
        assert_eq!(
            parsed.and_then(|date| date.to),
            Some("2024-01-16T15:45".to_string())
        );
    }

    #[test]
    fn date_range_keeps_the_repeater_of_the_start() {
        let parsed = parse_org_timestamp("<2024-01-15 Mon +1w>--<2024-01-16 Tue>");
        assert_eq!(
            parsed
                .and_then(|date| date.repeater)
                .map(|repeater| repeater.value),
            Some(1)
        );
    }

    #[test]
    fn warning_with_two_dashes_is_not_a_range() {
        let parsed = parse_org_timestamp("<2024-01-15 Mon --2d>");
        assert_eq!(
            parsed
                .as_ref()
                .and_then(|date| date.warning.as_ref())
                .map(|warning| warning.value),
            Some(2)
        );
        assert_eq!(parsed.and_then(|date| date.to), None);
    }

    #[test]
    fn range_with_an_invalid_end_is_rejected() {
        assert!(parse_org_timestamp("<2024-01-15 Mon>--<not a date>").is_none());
    }

    #[test]
    fn invalid_returns_none() {
        assert!(parse_org_timestamp("not a date").is_none());
    }

    #[test]
    fn localized_or_missing_day_name() {
        [
            "<2024-01-15 Пн>",
            "<2024-01-15 lun.>",
            "<2024-01-15>",
            "<2024-01-15 +1w>",
        ]
        .into_iter()
        .for_each(|raw| assert!(is_org_timestamp(raw), "{raw}"));
    }

    #[test]
    fn single_digit_hour_is_padded() {
        let parsed = parse_org_timestamp("<2024-01-15 Mon 9:05>").map(|date| date.date);
        assert_eq!(parsed.as_deref(), Some("2024-01-15T09:05"));
    }

    #[test]
    fn time_range_sets_to() {
        let parsed = parse_org_timestamp("<2024-01-15 Mon 10:00-11:30 +1w>");
        assert_eq!(
            parsed.as_ref().map(|date| date.date.as_str()),
            Some("2024-01-15T10:00")
        );
        assert_eq!(
            parsed.as_ref().and_then(|date| date.to.as_deref()),
            Some("2024-01-15T11:30")
        );
        assert_eq!(
            parsed.and_then(|date| date.repeater).map(|r| r.value),
            Some(1)
        );
    }

    #[test]
    fn rejects_malformed_timestamps() {
        [
            "<2024-01-15 Mon foo bar>",
            "<2024-01-15 Mon +1x>",
            "<2024-01-15 Mon 10:00 Tue>",
            "<2024-01-15 Mon 123:00>",
            "<2024-01-15 Mon 10:00-11>",
            "< 2024-01-15 Mon>",
            "<2024-01-15\nMon>",
            "<2024-01-15 Mon]",
        ]
        .into_iter()
        .for_each(|raw| assert!(!is_org_timestamp(raw), "{raw}"));
    }
}
