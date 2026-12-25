//! Claude's input files: a decision draft, and the answers for `kodare-decision answer`. A draft
//! that holds a field the CLI fills in is refused, so a stale `id` in a copied draft can never
//! collide. The fields are added as lines above the first key, so every byte Claude wrote is kept,
//! and problems are reported at their place in the draft.

use crate::records::check::{parse, Code, Problem};
use crate::records::yaml::Value;

/// With the place where the CLI's fields go.
pub struct Draft {
    bytes: Vec<u8>,
    /// Of the line of the first top-level key, after a BOM on line 1.
    at: usize,
    /// 1-based.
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
    /// `owned`: keys the draft must not have; `what` names the input in messages.
    pub fn parse(bytes: Vec<u8>, owned: &[&str], what: &str) -> Result<Draft, Vec<Problem>> {
        let root = parse(&bytes)?;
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

    /// `fields`: key, value as YAML text.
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

/// Only for the CLI's own values: IDs, times, hashes.
pub fn quoted(s: &str) -> String {
    format!("\"{s}\"")
}

/// Mapped back to the draft; a problem on an added line has no position.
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
