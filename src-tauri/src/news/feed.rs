//! Reads an RSS 2.0 feed as untrusted text: no markup is kept, no entity but XML's own five and
//! character references is resolved, a document type is refused, and every length has a limit.

use std::sync::LazyLock;

use kodare_core::time::days_from_civil;
use quick_xml::escape::resolve_predefined_entity;
use quick_xml::events::Event;
use quick_xml::Reader;
use regex::Regex;
use serde::{Deserialize, Serialize};

/// Where an entry may lead: Anthropic's own sites.
pub const LINK_HOSTS: [&str; 4] = [
    "code.claude.com",
    "claude.com",
    "www.anthropic.com",
    "anthropic.com",
];
/// In characters.
pub const MAX_TITLE: usize = 200;
pub const MAX_LINK: usize = 500;
/// Of a feed; the rest is not read.
const MAX_ENTRIES: usize = 200;
/// In bytes, of one element's text; the rest is passed over.
const MAX_TEXT: usize = 256 * 1024;
const MAX_DEPTH: usize = 32;
/// A later date is a mistake, and would keep its entry first.
const MAX_AHEAD_MS: i64 = 24 * 60 * 60 * 1000;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Entry {
    /// `https` on one of [`LINK_HOSTS`].
    pub url: String,
    pub title: String,
    /// Null when the feed gave none that can be used.
    pub date_ms: Option<i64>,
    pub new_model: bool,
}

/// `<title>`, `<link>`, `<pubDate>` and the text of one `<item>`.
#[derive(Default)]
struct Raw {
    title: String,
    link: String,
    date: String,
    text: String,
}

impl Raw {
    fn field(&mut self, name: &[u8]) -> Option<&mut String> {
        match name {
            b"title" => Some(&mut self.title),
            b"link" => Some(&mut self.link),
            b"pubDate" => Some(&mut self.date),
            b"description" | b"content:encoded" => Some(&mut self.text),
            _ => None,
        }
    }
}

/// None: not a whole RSS feed. An entry without a usable title or link is left out.
pub fn parse(body: &[u8], now_ms: i64) -> Option<Vec<Entry>> {
    let text = std::str::from_utf8(body).ok()?;
    let mut reader = Reader::from_str(text.strip_prefix('\u{feff}').unwrap_or(text));
    let mut path: Vec<Vec<u8>> = Vec::new();
    let mut raw: Option<Raw> = None;
    let mut entries = Vec::new();
    let mut whole = false;
    loop {
        let piece: String = match reader.read_event().ok()? {
            Event::Start(e) => {
                let name: &[u8] = e.name().into_inner().as_ref();
                let expected: Option<&[u8]> = match path.len() {
                    0 => Some(b"rss"),
                    1 => Some(b"channel"),
                    _ => None,
                };
                if path.len() >= MAX_DEPTH || whole || expected.is_some_and(|x| x != name) {
                    return None;
                }
                if path.len() == 2 && name == b"item" {
                    raw = Some(Raw::default());
                }
                path.push(name.to_vec());
                continue;
            }
            Event::End(_) => {
                path.pop()?;
                if path.len() == 2 {
                    if let Some(entry) = raw.take().and_then(|r| entry(&r, now_ms)) {
                        entries.push(entry);
                        if entries.len() == MAX_ENTRIES {
                            return Some(entries);
                        }
                    }
                }
                whole = path.is_empty();
                continue;
            }
            Event::Text(t) => t.xml10_content().into_owned(),
            Event::CData(t) => t.xml10_content().into_owned(),
            Event::GeneralRef(r) => match r.resolve_char_ref().ok()? {
                Some(c) => c.into(),
                // An unknown name becomes a blank, never what a feed says it stands for.
                None => resolve_predefined_entity(&r).unwrap_or(" ").to_owned(),
            },
            Event::DocType(_) => return None,
            Event::Eof => return whole.then_some(entries),
            _ => continue,
        };
        // Directly in one of the item's elements.
        if let ([_, _, _, name], Some(raw)) = (path.as_slice(), raw.as_mut()) {
            if let Some(field) = raw.field(name) {
                if field.len() + piece.len() <= MAX_TEXT {
                    field.push_str(&piece);
                }
            }
        }
    }
}

fn entry(raw: &Raw, now_ms: i64) -> Option<Entry> {
    let url = checked_link(raw.link.trim())?;
    let mut title = plain(&raw.title);
    let text = plain(&raw.text);
    if title.is_empty() || text == "Bug fixes and reliability improvements" {
        return None;
    }
    let mut models = new_models(&title);
    let version = title.starts_with(|c: char| c.is_ascii_digit())
        && title.chars().all(|c| c.is_ascii_digit() || c == '.');
    if version {
        // The changelog's titles are the version alone.
        title = format!("Claude Code {title}");
        models = new_models(&text);
        if !models.is_empty() {
            title = format!("{} · {title}", models.join(", "));
        }
    }
    if title.chars().count() > MAX_TITLE {
        title = title.chars().take(MAX_TITLE - 1).chain(['…']).collect();
    }
    Some(Entry {
        url,
        title,
        date_ms: date_ms(&raw.date).filter(|d| (0..=now_ms + MAX_AHEAD_MS).contains(d)),
        new_model: !models.is_empty(),
    })
}

/// As the address will be opened.
pub fn checked_link(link: &str) -> Option<String> {
    let url = reqwest::Url::parse(link).ok()?;
    let usable = url.scheme() == "https"
        && url.host_str().is_some_and(|h| LINK_HOSTS.contains(&h))
        && url.port().is_none()
        && url.username().is_empty()
        && url.password().is_none()
        && url.as_str().len() <= MAX_LINK;
    usable.then(|| url.into())
}

/// Without tags, on one line. The page shows it as text, so what is missed here is only ugly.
fn plain(html: &str) -> String {
    static TAG: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"<[/!?A-Za-z][^<>]*>").unwrap());
    let text = TAG.replace_all(html, " ");
    let text = [
        ("&nbsp;", " "),
        ("&lt;", "<"),
        ("&gt;", ">"),
        ("&quot;", "\""),
        ("&#39;", "'"),
        ("&amp;", "&"),
    ]
    .iter()
    .fold(text.into_owned(), |t, (from, to)| t.replace(from, to));
    text.split(|c: char| c.is_whitespace() || c.is_control())
        .filter(|w| !w.is_empty())
        .collect::<Vec<_>>()
        .join(" ")
}

/// The models a text presents as new ("Added Claude Opus 5.6"), not those it only names ("Added
/// fast mode for Opus 5.6").
fn new_models(text: &str) -> Vec<String> {
    const NAME: &str = r"[A-Z][a-z]{2,15} \d{1,2}(?:\.\d{1,2})?\b";
    static NEW: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(&format!(
            r"\b(?:Added|Introducing|Announcing)(?: support for)? Claude {NAME}(?:(?:,| and|, and) (?:Claude )?{NAME})*"
        ))
        .unwrap()
    });
    static ONE: LazyLock<Regex> = LazyLock::new(|| Regex::new(NAME).unwrap());
    let mut models: Vec<String> = Vec::new();
    for said in NEW.find_iter(text) {
        for name in ONE.find_iter(said.as_str()).map(|m| m.as_str()) {
            let product = name.starts_with("Code ") || name.starts_with("Desktop ");
            if !product && models.len() < 4 && !models.iter().any(|m| m == name) {
                models.push(name.to_owned());
            }
        }
    }
    models
}

/// RSS' form of a date: `Wed, 23 Dec 2026 06:09:02 GMT`, the day's name and the seconds optional,
/// the zone also `+0100`.
fn date_ms(date: &str) -> Option<i64> {
    static FORM: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(concat!(
            r"^(?:[A-Za-z]{3}, ?)?(\d{1,2}) ([A-Za-z]{3}) (\d{4}) (\d{2}):(\d{2})(?::(\d{2}))?",
            r" (?:GMT|UTC|UT|Z|([+-])(\d{2})(\d{2}))$"
        ))
        .unwrap()
    });
    const MONTHS: [&str; 12] = [
        "jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec",
    ];
    let c = FORM.captures(date.trim())?;
    let num = |i: usize| c.get(i).map_or(Some(0), |m| m.as_str().parse::<i64>().ok());
    let month = c[2].to_ascii_lowercase();
    let month = MONTHS.iter().position(|m| *m == month)? as i64 + 1;
    let (day, year) = (num(1)?, num(3)?);
    let (hour, minute, second) = (num(4)?, num(5)?, num(6)?);
    let zone = num(8)? * 60 + num(9)?;
    let zone = if c.get(7).is_some_and(|s| s.as_str() == "-") {
        -zone
    } else {
        zone
    };
    if !(1..=31).contains(&day) || hour > 23 || minute > 59 || second > 60 {
        return None;
    }
    let minutes = days_from_civil(year, month, day) * 1440 + hour * 60 + minute - zone;
    Some((minutes * 60 + second) * 1000)
}

#[cfg(test)]
mod tests {
    use super::*;

    const NOW: i64 = 1_798_040_000_000; // 2026-12-23

    fn feed(items: &str) -> String {
        format!("<?xml version=\"1.0\"?><rss version=\"2.0\"><channel><title>T</title>{items}</channel></rss>")
    }

    fn item(title: &str, link: &str, rest: &str) -> String {
        format!("<item><title>{title}</title><link>{link}</link>{rest}</item>")
    }

    const LINK: &str = "https://claude.com/resources/articles/a";

    fn one(title: &str, rest: &str) -> Entry {
        let mut all = parse(feed(&item(title, LINK, rest)).as_bytes(), NOW).unwrap();
        assert_eq!(all.len(), 1);
        all.remove(0)
    }

    #[test]
    fn no_entity_is_expanded_and_a_document_type_is_refused() {
        assert_eq!(one("a &unknown; b", "").title, "a b");
        let bomb = format!(
            "<!DOCTYPE rss [<!ENTITY a \"aaaa\"><!ENTITY b \"&a;&a;\">]>{}",
            feed(&item("&b;", LINK, "")).replace("<?xml version=\"1.0\"?>", "")
        );
        assert_eq!(parse(bomb.as_bytes(), NOW), None);
        assert_eq!(parse(b"<!DOCTYPE html><html></html>", NOW), None);
    }

    #[test]
    fn only_https_links_to_anthropics_sites_are_kept() {
        for (link, ok) in [
            (LINK, true),
            ("https://code.claude.com/docs/en/changelog#2-1-357", true),
            ("https://www.anthropic.com/news/x", true),
            ("https://claude.com:443/x", true),
            ("http://claude.com/x", false),
            ("https://claude.com.evil.example/x", false),
            ("https://evil.example/claude.com", false),
            ("https://claude.com@evil.example/x", false),
            ("https://evil@claude.com/x", false),
            ("https://claude.com:8443/x", false),
            ("https://claude.com\\@evil.example/", true), // the parser's `/`: still claude.com
            ("javascript:alert(1)", false),
            ("file:///etc/passwd", false),
            ("/resources", false),
            ("", false),
        ] {
            assert_eq!(checked_link(link).is_some(), ok, "{link}");
        }
        assert_eq!(checked_link(&format!("{LINK}{}", "a".repeat(600))), None);
        let entries = parse(
            feed(&(item("bad", "https://evil.example/", "") + &item("good", LINK, ""))).as_bytes(),
            NOW,
        );
        assert_eq!(entries.unwrap().len(), 1);
    }
}
