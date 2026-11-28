//! Claude's input files: a decision draft for `new` (without `id` and `created_at`) and the answers for `answer`
//! (`answers` and `rationale` only). The CLI owns the fields it fills in: a draft that has one of them is refused
//! (D-175), so a stale `id` in a copied draft can never collide.
//!
//! The fields are added as lines just above the draft's first top-level key, with its indentation, so every byte
//! Claude wrote — comments, block scalars, key order, quoting — is kept. Problems found in the result are reported at
//! their place in the draft (the added lines shifted out; a problem on an added line has no position).

use std::io::Read;

use kodare_core::decisions::validate::{self, Code, Problem};
use kodare_core::decisions::yaml::{Value, MAX_BYTES};

use crate::args::Input;

/// Reads `input` (a file or stdin), at most [`MAX_BYTES`]; `Err` is the sentence why not.
pub fn read(input: &Input) -> Result<Vec<u8>, String> {
    let mut bytes = Vec::new();
    let (shown, got) = match input {
        Input::Stdin => (
            "standard input".to_owned(),
            std::io::stdin()
                .lock()
                .take(MAX_BYTES as u64 + 1)
                .read_to_end(&mut bytes),
        ),
        Input::File(path) => {
            let shown = path.display().to_string();
            let got = std::fs::File::open(path).and_then(|f| {
                if !f.metadata()?.is_file() {
                    return Err(std::io::Error::new(
                        std::io::ErrorKind::InvalidInput,
                        "not a regular file",
                    ));
                }
                f.take(MAX_BYTES as u64 + 1).read_to_end(&mut bytes)
            });
            (shown, got)
        }
    };
    got.map_err(|e| format!("{shown} cannot be read: {e}"))?;
    if bytes.len() > MAX_BYTES {
        return Err(format!(
            "{shown} is larger than {} KiB; nothing was written",
            MAX_BYTES / 1024
        ));
    }
    Ok(bytes)
}

/// A parsed input with the place where the CLI's fields go.
pub struct Draft {
    bytes: Vec<u8>,
    /// Byte offset of the line of the first top-level key (after a BOM on line 1).
    at: usize,
    /// That line (1-based).
    line: u32,
    indent: String,
}

/// How many lines [`Draft::with`] added and where.
#[derive(Debug, Clone, Copy)]
pub struct Shift {
    line: u32,
    added: u32,
}

fn problem(code: Code, path: &str, message: String, pos: Option<(u32, u32)>) -> Problem {
    Problem {
        code,
        path: path.to_owned(),
        message,
        line: pos.map(|p| p.0),
        column: pos.map(|p| p.1),
    }
}

impl Draft {
    /// Parses `bytes` as a block mapping without any of the keys in `owned` (`what` names the input in messages).
    pub fn parse(bytes: Vec<u8>, owned: &[&str], what: &str) -> Result<Draft, Vec<Problem>> {
        let root = validate::parse(&bytes)?;
        let Value::Map(entries) = &root.value else {
            return Err(vec![problem(
                Code::WrongType,
                "",
                format!("{what} must be a mapping of fields (key: value lines)"),
                Some((root.pos.line, root.pos.column)),
            )]);
        };
        let refused: Vec<Problem> = entries
            .iter()
            .filter(|e| owned.contains(&e.key.as_str()))
            .map(|e| {
                problem(
                    Code::FieldNotAllowed,
                    &e.key,
                    format!(
                        "{what} must not contain {}: kodare-decision sets it (remove the line)",
                        e.key
                    ),
                    Some((e.key_pos.line, e.key_pos.column)),
                )
            })
            .collect();
        if !refused.is_empty() {
            return Err(refused);
        }
        let Some(first) = entries.first() else {
            return Err(vec![problem(
                Code::WrongType,
                "",
                format!(
                    "{what} must be a block mapping of fields (key: value lines), not an empty one"
                ),
                Some((root.pos.line, root.pos.column)),
            )]);
        };
        let text = String::from_utf8_lossy(&bytes);
        let line = first.key_pos.line;
        let mut at: usize = text
            .split_inclusive('\n')
            .take(line.saturating_sub(1) as usize)
            .map(str::len)
            .sum();
        let mut rest = &text[at..];
        let mut bom = false;
        if line == 1 && rest.starts_with('\u{FEFF}') {
            at += '\u{FEFF}'.len_utf8();
            rest = &rest['\u{FEFF}'.len_utf8()..];
            bom = true;
        }
        let indent: String = rest.chars().take_while(|c| *c == ' ').collect();
        let column = first.key_pos.column as usize;
        let block = column == indent.len() + 1 || (bom && column == indent.len() + 2);
        if !block {
            return Err(vec![problem(
                Code::WrongType,
                "",
                format!("{what} must be a block mapping of fields (key: value lines), not a flow mapping ({{…}})"),
                Some((first.key_pos.line, first.key_pos.column)),
            )]);
        }
        Ok(Draft {
            bytes,
            at,
            line,
            indent,
        })
    }

    /// The bytes with `fields` (key, value as YAML text) added above the first key.
    pub fn with(&self, fields: &[(&str, String)]) -> (Vec<u8>, Shift) {
        let mut out = Vec::with_capacity(self.bytes.len() + 160);
        out.extend_from_slice(&self.bytes[..self.at]);
        for (key, value) in fields {
            out.extend_from_slice(format!("{}{key}: {value}\n", self.indent).as_bytes());
        }
        out.extend_from_slice(&self.bytes[self.at..]);
        let shift = Shift {
            line: self.line,
            added: u32::try_from(fields.len()).unwrap_or(u32::MAX),
        };
        (out, shift)
    }
}

/// `s` as a YAML double-quoted scalar (only for the CLI's own values: IDs, times, hashes).
pub fn quoted(s: &str) -> String {
    format!("\"{s}\"")
}

/// Problems of the result mapped back to the draft.
pub fn unshift(problems: Vec<Problem>, shift: Shift) -> Vec<Problem> {
    problems
        .into_iter()
        .map(|mut p| {
            if let Some(line) = p.line {
                if line >= shift.line + shift.added {
                    p.line = Some(line - shift.added);
                } else if line >= shift.line {
                    p.line = None;
                    p.column = None;
                }
            }
            p
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn draft(text: &str) -> Result<Draft, Vec<Problem>> {
        Draft::parse(text.as_bytes().to_vec(), &["id", "created_at"], "the draft")
    }

    #[test]
    fn fields_go_above_the_first_key_keeping_everything_else() {
        let text = "# a comment\n---\nschema_version: 1 # one\ntitle: |\n  Two\n  lines\n";
        let d = draft(text).unwrap();
        let (out, shift) = d.with(&[("id", "DEC-000001".into()), ("created_at", quoted("t"))]);
        assert_eq!(
            String::from_utf8(out).unwrap(),
            "# a comment\n---\nid: DEC-000001\ncreated_at: \"t\"\nschema_version: 1 # one\ntitle: |\n  Two\n  lines\n"
        );
        let p = |line| Problem {
            code: Code::MissingField,
            path: String::new(),
            message: String::new(),
            line: Some(line),
            column: Some(1),
        };
        let back = unshift(vec![p(2), p(3), p(4), p(6)], shift);
        let lines: Vec<_> = back.iter().map(|p| p.line).collect();
        assert_eq!(lines, [Some(2), None, None, Some(4)]);
    }

    #[test]
    fn an_indented_root_and_a_bom_are_kept() {
        let d = draft("\u{FEFF}  a: 1\n  b: 2\n").unwrap();
        let (out, _) = d.with(&[("id", "X".into())]);
        assert_eq!(
            String::from_utf8(out).unwrap(),
            "\u{FEFF}  id: X\n  a: 1\n  b: 2\n"
        );
    }

    #[test]
    fn refused_inputs() {
        let codes = |t: &str| -> Vec<&'static str> {
            draft(t)
                .err()
                .unwrap()
                .iter()
                .map(|p| p.code.as_str())
                .collect()
        };
        assert_eq!(
            codes("id: DEC-000001\ncreated_at: x\ntitle: t\n"),
            ["field_not_allowed", "field_not_allowed"]
        );
        assert_eq!(codes("{title: t}\n"), ["wrong_type"]);
        assert_eq!(codes("- a\n"), ["wrong_type"]);
        assert_eq!(codes(""), ["wrong_type"]);
        assert_eq!(codes("a: [\n"), ["yaml_syntax"]);
    }
}
