//! ISO 8601 timestamps as servers send them (Jira `2024-05-01T10:00:00.000+0200`, GitHub
//! `2024-05-01T08:00:00Z`), in milliseconds since the Unix epoch.

use kodare_core::time::{civil_from_days, days_from_civil};

/// The UTC date `YYYY-MM-DD`; None outside the years 0..=9999.
pub fn date_of_ms(ms: i64) -> Option<String> {
    let (y, m, d) = civil_from_days(ms.div_euclid(86_400_000));
    (0..=9999)
        .contains(&y)
        .then(|| format!("{y:04}-{m:02}-{d:02}"))
}

fn num(s: &str) -> Option<i64> {
    if s.is_empty() || !s.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    s.parse().ok()
}

/// `YYYY-MM-DDTHH:MM:SS[.fff…](Z|±HH:MM|±HHMM)`; None for anything else, a missing zone included: a
/// local time is not an instant.
pub fn parse_ms(s: &str) -> Option<i64> {
    let s = s.trim();
    if !s.is_ascii() || s.len() < 20 {
        return None;
    }
    let (date, rest) = (&s[..10], &s[10..]);
    if !(rest.starts_with('T') || rest.starts_with('t') || rest.starts_with(' ')) {
        return None;
    }
    let rest = &rest[1..];
    let mut d = date.split('-');
    let (y, mo, da) = (num(d.next()?)?, num(d.next()?)?, num(d.next()?)?);
    if d.next().is_some() || date.as_bytes()[4] != b'-' {
        return None;
    }
    if rest.len() < 8 || rest.as_bytes()[2] != b':' || rest.as_bytes()[5] != b':' {
        return None;
    }
    let (h, mi, se) = (num(&rest[0..2])?, num(&rest[3..5])?, num(&rest[6..8])?);
    let mut rest = &rest[8..];
    let mut ms = 0;
    if let Some(frac) = rest.strip_prefix('.') {
        let digits = frac.bytes().take_while(u8::is_ascii_digit).count();
        if digits == 0 {
            return None;
        }
        let first3: String = frac[..digits]
            .chars()
            .chain("000".chars())
            .take(3)
            .collect();
        ms = num(&first3)?;
        rest = &frac[digits..];
    }
    let offset_min = match rest {
        "Z" | "z" => 0,
        _ => {
            let sign = match rest.as_bytes().first()? {
                b'+' => 1,
                b'-' => -1,
                _ => return None,
            };
            let z = &rest[1..];
            let (oh, om) = match z.len() {
                5 if z.as_bytes()[2] == b':' => (num(&z[0..2])?, num(&z[3..5])?),
                4 => (num(&z[0..2])?, num(&z[2..4])?),
                2 => (num(z)?, 0),
                _ => return None,
            };
            if oh > 23 || om > 59 {
                return None;
            }
            sign * (oh * 60 + om)
        }
    };
    if !(1..=12).contains(&mo) || !(1..=31).contains(&da) || h > 23 || mi > 59 || se > 60 {
        return None;
    }
    let days = days_from_civil(y, mo, da);
    let secs = days * 86_400 + h * 3600 + mi * 60 + se - offset_min * 60;
    Some(secs * 1000 + ms)
}

/// How far a server's clock may be behind Kodare's when a comment found after a failed request is
/// matched by its creation time.
pub const CLOCK_SKEW_MS: i64 = 30_000;

/// At `since_ms` or later, allowing [`CLOCK_SKEW_MS`]; false when `created` is unreadable.
pub fn created_since(created: &serde_json::Value, since_ms: i64) -> bool {
    created
        .as_str()
        .and_then(parse_ms)
        .is_some_and(|t| t >= since_ms - CLOCK_SKEW_MS)
}
