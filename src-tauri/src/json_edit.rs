//! Text edits of one top-level member of a JSON object, so a file someone else owns keeps its formatting, key order
//! and every byte Kodare does not mean to change (§4G, gap assessment S-D2; used for Claude Code's `settings.json`).
//!
//! The scanner only finds the byte ranges of the top-level members; it does not judge the JSON. The caller parses the
//! edited text and compares it with the value it meant to write ([`crate::statusline_install`]), and re-serialises
//! only when that check fails (then the whole-file backup is the way back).

use serde_json::Value;

struct Member {
    key: String,
    key_start: usize,
    value_start: usize,
    value_end: usize,
}

struct Top {
    open: usize,
    close: usize,
    members: Vec<Member>,
}

fn skip_ws(b: &[u8], mut i: usize) -> usize {
    while i < b.len() && matches!(b[i], b' ' | b'\t' | b'\n' | b'\r') {
        i += 1;
    }
    i
}

/// The end (one past the closing quote) of the string starting at `i` (a `"`).
fn string_end(b: &[u8], mut i: usize) -> Option<usize> {
    i += 1;
    while i < b.len() {
        match b[i] {
            b'\\' => i += 2,
            b'"' => return Some(i + 1),
            _ => i += 1,
        }
    }
    None
}

/// The end of the value starting at `i`.
fn value_end(b: &[u8], i: usize) -> Option<usize> {
    match *b.get(i)? {
        b'"' => string_end(b, i),
        b'{' | b'[' => {
            let mut depth = 0usize;
            let mut j = i;
            while j < b.len() {
                match b[j] {
                    b'"' => {
                        j = string_end(b, j)?;
                        continue;
                    }
                    b'{' | b'[' => depth += 1,
                    b'}' | b']' => {
                        depth -= 1;
                        if depth == 0 {
                            return Some(j + 1);
                        }
                    }
                    _ => {}
                }
                j += 1;
            }
            None
        }
        _ => {
            let mut j = i;
            while j < b.len() && !matches!(b[j], b',' | b'}' | b']' | b' ' | b'\t' | b'\n' | b'\r')
            {
                j += 1;
            }
            (j > i).then_some(j)
        }
    }
}

fn parse_top(text: &str) -> Option<Top> {
    let b = text.as_bytes();
    let open = skip_ws(b, 0);
    if b.get(open) != Some(&b'{') {
        return None;
    }
    let mut members = Vec::new();
    let mut i = skip_ws(b, open + 1);
    let close = if b.get(i) == Some(&b'}') {
        i
    } else {
        loop {
            if b.get(i) != Some(&b'"') {
                return None;
            }
            let key_start = i;
            let key_end = string_end(b, i)?;
            let key: String = serde_json::from_str(&text[key_start..key_end]).ok()?;
            i = skip_ws(b, key_end);
            if b.get(i) != Some(&b':') {
                return None;
            }
            let value_start = skip_ws(b, i + 1);
            let end = value_end(b, value_start)?;
            members.push(Member {
                key,
                key_start,
                value_start,
                value_end: end,
            });
            i = skip_ws(b, end);
            match b.get(i) {
                Some(b',') => i = skip_ws(b, i + 1),
                Some(b'}') => break i,
                _ => return None,
            }
        }
    };
    (skip_ws(b, close + 1) == b.len()).then_some(Top {
        open,
        close,
        members,
    })
}

impl Top {
    /// The member serde_json keeps for `key` (the last one).
    fn find(&self, key: &str) -> Option<usize> {
        self.members.iter().rposition(|m| m.key == key)
    }

    /// The whitespace before the first member (a newline and the members' indentation, or a space, or nothing).
    fn lead<'a>(&self, text: &'a str) -> &'a str {
        self.members
            .first()
            .map_or("", |m| &text[self.open + 1..m.key_start])
    }
}

/// The raw text of the top-level member `key`'s value, as it is in the file.
pub fn member_text<'a>(text: &'a str, key: &str) -> Option<&'a str> {
    let top = parse_top(text)?;
    let m = &top.members[top.find(key)?];
    Some(&text[m.value_start..m.value_end])
}

/// `value` as a member value under the indentation `lead` (the whitespace before the members): pretty with the same
/// indentation unit when the members are on lines of their own, else on one line.
pub fn render(value: &Value, lead: &str) -> String {
    let Some(nl) = lead.rfind('\n') else {
        return serde_json::to_string(value).unwrap_or_default();
    };
    let indent = &lead[nl + 1..];
    let unit = if indent.is_empty() { "  " } else { indent };
    let mut out = Vec::new();
    let fmt = serde_json::ser::PrettyFormatter::with_indent(unit.as_bytes());
    let mut ser = serde_json::Serializer::with_formatter(&mut out, fmt);
    if serde::Serialize::serialize(value, &mut ser).is_err() {
        return serde_json::to_string(value).unwrap_or_default();
    }
    String::from_utf8_lossy(&out).replace('\n', &format!("\n{indent}"))
}

/// The indentation lead of the members of `text` (for [`render`]); "\n  " for an empty object.
pub fn lead_of(text: &str) -> String {
    match parse_top(text) {
        Some(top) if !top.members.is_empty() => top.lead(text).to_owned(),
        _ => "\n  ".into(),
    }
}

/// `text` with the top-level member `key` set to `value_text` (replaced in place, or added after the last member).
/// None when `text` is not an object the scanner understands.
pub fn set_member(text: &str, key: &str, value_text: &str) -> Option<String> {
    let top = parse_top(text)?;
    let quoted = serde_json::to_string(key).ok()?;
    if let Some(k) = top.find(key) {
        let m = &top.members[k];
        return Some(format!(
            "{}{value_text}{}",
            &text[..m.value_start],
            &text[m.value_end..]
        ));
    }
    match top.members.last() {
        None => Some(format!(
            "{}{{\n  {quoted}: {value_text}\n}}{}",
            &text[..top.open],
            &text[top.close + 1..]
        )),
        Some(last) => {
            let lead = top.lead(text);
            let lead = if lead.is_empty() { " " } else { lead };
            Some(format!(
                "{},{lead}{quoted}: {value_text}{}",
                &text[..last.value_end],
                &text[last.value_end..]
            ))
        }
    }
}

/// `text` without the top-level member `key` (unchanged when it has none). None when `text` is not an object the
/// scanner understands.
pub fn remove_member(text: &str, key: &str) -> Option<String> {
    let top = parse_top(text)?;
    let Some(k) = top.find(key) else {
        return Some(text.to_owned());
    };
    let (from, to) = if top.members.len() == 1 {
        (top.open + 1, top.close)
    } else if k == 0 {
        (top.members[0].key_start, top.members[1].key_start)
    } else {
        (top.members[k - 1].value_end, top.members[k].value_end)
    };
    Some(format!("{}{}", &text[..from], &text[to..]))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn replaces_a_value_in_place_and_keeps_every_other_byte() {
        let text =
            "{\n    \"a\": 1, \"statusLine\" :  {\"x\": [1, \"}\"]}  ,\n  \"z\": \"\\\"q\"\n}\n";
        let out = set_member(text, "statusLine", "7").unwrap();
        assert_eq!(
            out,
            "{\n    \"a\": 1, \"statusLine\" :  7  ,\n  \"z\": \"\\\"q\"\n}\n"
        );
        assert_eq!(member_text(text, "statusLine"), Some("{\"x\": [1, \"}\"]}"));
    }

    #[test]
    fn adds_after_the_last_member_with_the_files_indentation() {
        let text = "{\n\t\"a\": 1\n}";
        let v = json!({"type": "command", "command": "c"});
        let out = set_member(text, "statusLine", &render(&v, &lead_of(text))).unwrap();
        assert_eq!(
            out,
            "{\n\t\"a\": 1,\n\t\"statusLine\": {\n\t\t\"type\": \"command\",\n\t\t\"command\": \"c\"\n\t}\n}"
        );
        let one_line = set_member(r#"{"a":1}"#, "k", "2").unwrap();
        assert_eq!(one_line, r#"{"a":1, "k": 2}"#);
        assert_eq!(set_member(" {} ", "k", "2").unwrap(), " {\n  \"k\": 2\n} ");
    }

    #[test]
    fn removes_first_middle_last_and_only_members() {
        let text = "{\n  \"a\": 1,\n  \"b\": [2],\n  \"c\": 3\n}";
        assert_eq!(
            remove_member(text, "a").unwrap(),
            "{\n  \"b\": [2],\n  \"c\": 3\n}"
        );
        assert_eq!(
            remove_member(text, "b").unwrap(),
            "{\n  \"a\": 1,\n  \"c\": 3\n}"
        );
        assert_eq!(
            remove_member(text, "c").unwrap(),
            "{\n  \"a\": 1,\n  \"b\": [2]\n}"
        );
        assert_eq!(remove_member("{ \"a\": 1 }\n", "a").unwrap(), "{}\n");
        assert_eq!(remove_member(text, "none").unwrap(), text);
    }

    #[test]
    fn refuses_what_it_does_not_understand() {
        assert!(set_member("[1]", "k", "1").is_none());
        assert!(set_member("{\"a\": 1} x", "k", "1").is_none());
        assert!(set_member("{\"a\" 1}", "k", "1").is_none());
        assert!(set_member("{\"a\": \"open", "k", "1").is_none());
    }
}
