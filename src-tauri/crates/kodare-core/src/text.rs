//! Which characters of others' text show as nothing or turn its direction: the text could read as something else on
//! screen, or say to Claude Code what the user cannot see. The pages have the same list (`src/text/visible.ts`);
//! `src/text/hidden.cases.json` holds the two together.

/// Any but tab and line feed; the joiners only by what follows ([`marked`]).
fn always(c: char) -> bool {
    (c.is_control() && c != '\n' && c != '\t')
        || matches!(c,
            '\u{ad}' | '\u{61c}' | '\u{180e}' | '\u{200b}' | '\u{200e}' | '\u{200f}'
            | '\u{2028}'..='\u{202e}' | '\u{2060}'..='\u{206f}' | '\u{feff}'
            | '\u{fff9}'..='\u{fffb}' | '\u{e0000}'..='\u{e007f}')
}

/// Each character, and whether it is hidden. The zero-width (non-)joiners belong to Persian and Indic writing and to
/// emoji: they hide only before an ASCII character or at the end.
pub fn marked(text: &str) -> impl Iterator<Item = (char, bool)> + '_ {
    let mut chars = text.chars().peekable();
    std::iter::from_fn(move || {
        let c = chars.next()?;
        let joins = matches!(c, '\u{200c}' | '\u{200d}');
        let hidden = always(c) || (joins && chars.peek().is_none_or(char::is_ascii));
        Some((c, hidden))
    })
}

pub fn has_hidden(text: &str) -> bool {
    marked(text).any(|(_, hidden)| hidden)
}

/// With U+FFFD for each hidden character.
pub fn visible(text: &str) -> String {
    let shown = |(c, hidden)| if hidden { '\u{fffd}' } else { c };
    marked(text).map(shown).collect()
}

/// Without them.
pub fn without_hidden(text: &str) -> String {
    let kept = marked(text).filter(|(_, hidden)| !hidden);
    kept.map(|(c, _)| c).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The pages pass the same table: `src/text/visible.test.ts`.
    #[test]
    fn what_the_table_hides_is_hidden_here_too() {
        let table = include_str!("../../../../src/text/hidden.cases.json");
        let table: serde_json::Value = serde_json::from_str(table).unwrap();
        for case in table["shown"].as_array().unwrap() {
            let (text, out) = (case["in"].as_str().unwrap(), case["out"].as_str().unwrap());
            assert_eq!(visible(text), out, "{}", case["name"]);
            assert_eq!(has_hidden(text), text != out);
        }
        let hex = |s| u32::from_str_radix(s, 16).unwrap();
        let ranges = table["hidden"].as_array().unwrap().iter().map(|r| {
            let r = r.as_str().unwrap();
            let (from, to) = r.split_once('-').unwrap_or((r, r));
            hex(from)..=hex(to)
        });
        let ranges: Vec<_> = ranges.collect();
        for c in '\0'..=char::MAX {
            let listed = ranges.iter().any(|r| r.contains(&u32::from(c)));
            assert_eq!(always(c), listed, "{:x}", u32::from(c));
        }
    }
}
