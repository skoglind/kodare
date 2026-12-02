//! The one safe YAML entry for decision-protocol files (T-DEC-03, REQ-DEC-02, AC-M6-02, D-170) and the writer of the
//! answer files Kodare creates.
//!
//! Reading: [`parse`] / [`parse_node`] take a file's bytes and accept only what the protocol needs (decision protocol
//! §2): at most [`MAX_BYTES`] (checked before anything else), UTF-8 (one leading BOM allowed), one YAML 1.2 document,
//! no tags of any kind (also `!!str`), no anchors and no aliases (so nothing is ever expanded and a "billion laughs"
//! document fails at its first anchor), collections nested at most [`MAX_DEPTH`] deep, mapping keys that are scalars
//! and unique. Plain scalars resolve by the YAML 1.2 core schema (`yes` and `no` stay strings, no sexagesimal
//! numbers, no timestamps); quoted and block scalars are always strings. Values are never converted: a number where
//! a string is expected is a `type` error.
//!
//! The events come from `saphyr-parser` (pure Rust, no `unsafe`, no alias expansion); the document tree, every limit
//! and the serde mapping are ours, so the limits do not depend on the parser's options.
//!
//! Writing: [`emit_answer`] produces the exact bytes Kodare hashes and writes for an answer (§5.1 / §5.2 key order,
//! LF, a final newline), plain scalars where YAML reads them back as the same string, double quotes otherwise.

mod de;
mod emit;

use std::collections::HashSet;
use std::fmt;

use saphyr_parser::{Event, Parser, ScalarStyle, ScanError, Span};
use serde::de::DeserializeOwned;
use serde::Serialize;

pub use emit::{emit_answer, emit_closure, emit_used};
pub(crate) use emit::{flow_scalar, scalar};

/// The largest file the parser reads (decision protocol §2, AC-M6-02): 256 KiB.
pub const MAX_BYTES: usize = 256 * 1024;

/// The deepest nesting of sequences and mappings accepted (the top-level mapping is depth 1).
pub const MAX_DEPTH: usize = 64;

/// Why a file was rejected; `code` is stable (validation T-M6-01, the UI T-M7-03, `kodare-decision --json`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum YamlErrorCode {
    /// Larger than [`MAX_BYTES`]; not parsed.
    TooLarge,
    /// Not valid UTF-8 (UTF-16 files included).
    NotUtf8,
    /// An explicit tag (`!foo`, `!!python/object`, `!!str`, `!`).
    Tag,
    /// An anchor (`&a`) or an alias (`*a`).
    Alias,
    /// Collections nested deeper than [`MAX_DEPTH`].
    Depth,
    /// A mapping key given twice.
    DuplicateKey,
    /// Not well-formed YAML, or a sequence or mapping used as a key.
    Syntax,
    /// A second document (`---` after the first).
    MultipleDocuments,
    /// Well-formed, but a value has the wrong type for the target (a missing field, a number for a string, an
    /// integer out of range).
    Type,
}

impl YamlErrorCode {
    /// The code as serialized.
    pub fn as_str(self) -> &'static str {
        match self {
            YamlErrorCode::TooLarge => "tooLarge",
            YamlErrorCode::NotUtf8 => "notUtf8",
            YamlErrorCode::Tag => "tag",
            YamlErrorCode::Alias => "alias",
            YamlErrorCode::Depth => "depth",
            YamlErrorCode::DuplicateKey => "duplicateKey",
            YamlErrorCode::Syntax => "syntax",
            YamlErrorCode::MultipleDocuments => "multipleDocuments",
            YamlErrorCode::Type => "type",
        }
    }
}

/// A rejected file: the code, a sentence, where (1-based line and column, in characters) and, for `type` errors,
/// the path to the value (`answers[2].option_ids`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct YamlError {
    pub code: YamlErrorCode,
    pub message: String,
    pub line: Option<u32>,
    pub column: Option<u32>,
    pub path: Option<String>,
}

impl YamlError {
    fn new(code: YamlErrorCode, message: impl Into<String>, pos: Option<Pos>) -> Self {
        YamlError {
            code,
            message: message.into(),
            line: pos.map(|p| p.line),
            column: pos.map(|p| p.column),
            path: None,
        }
    }
}

impl fmt::Display for YamlError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        if let Some(path) = &self.path {
            write!(f, "{path}: ")?;
        }
        f.write_str(&self.message)?;
        if let (Some(line), Some(column)) = (self.line, self.column) {
            write!(f, " (line {line}, column {column})")?;
        }
        Ok(())
    }
}

impl std::error::Error for YamlError {}

/// A position in the file: 1-based line and column (columns count characters).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Pos {
    pub line: u32,
    pub column: u32,
}

/// A parsed value with the position where it starts.
#[derive(Debug, Clone, PartialEq)]
pub struct Node {
    pub value: Value,
    pub pos: Pos,
}

/// A YAML 1.2 core-schema value. Mapping keys are strings (the scalar's text); their order is the file's.
#[derive(Debug, Clone, PartialEq)]
pub enum Value {
    Null,
    Bool(bool),
    Int(i64),
    Float(f64),
    Str(String),
    Seq(Vec<Node>),
    Map(Vec<Entry>),
}

/// One mapping entry.
#[derive(Debug, Clone, PartialEq)]
pub struct Entry {
    pub key: String,
    pub key_pos: Pos,
    pub value: Node,
}

/// Parses a protocol file into `T` (serde), with every rule of the module docs. `T` decides the shape; a mismatch
/// is a `type` error with the path and position of the value.
pub fn parse<T: DeserializeOwned>(bytes: &[u8]) -> Result<T, YamlError> {
    let node = parse_node(bytes)?;
    de::from_node(&node)
}

/// Parses a protocol file into a [`Node`] tree, for validation that reports every problem with its position.
pub fn parse_node(bytes: &[u8]) -> Result<Node, YamlError> {
    if bytes.len() > MAX_BYTES {
        return Err(YamlError::new(
            YamlErrorCode::TooLarge,
            format!(
                "the file is {} bytes; at most {MAX_BYTES} are read",
                bytes.len()
            ),
            None,
        ));
    }
    let text = std::str::from_utf8(bytes).map_err(|e| {
        YamlError::new(
            YamlErrorCode::NotUtf8,
            "the file is not valid UTF-8",
            Some(pos_of_offset(bytes, e.valid_up_to())),
        )
    })?;
    Builder {
        parser: Parser::new_from_str(text),
    }
    .document()
}

/// The 1-based line and column of a byte offset in the valid UTF-8 prefix `bytes[..offset]`.
fn pos_of_offset(bytes: &[u8], offset: usize) -> Pos {
    let prefix = String::from_utf8_lossy(&bytes[..offset]);
    let line = prefix.matches('\n').count() + 1;
    let column = prefix.rsplit('\n').next().map_or(0, |l| l.chars().count()) + 1;
    Pos {
        line: to_u32(line),
        column: to_u32(column),
    }
}

fn to_u32(n: usize) -> u32 {
    u32::try_from(n).unwrap_or(u32::MAX)
}

fn pos_of(span: &Span) -> Pos {
    Pos {
        line: to_u32(span.start.line()),
        column: to_u32(span.start.col() + 1),
    }
}

fn scan_error(e: &ScanError) -> YamlError {
    let m = e.marker();
    // The scanner stops at 255 nested flow collections by itself, sometimes before our own limit sees the 65th (it
    // reads ahead while a simple key is possible): the same problem, so the same code.
    let code = if e.info().contains("recursion limit") {
        YamlErrorCode::Depth
    } else {
        YamlErrorCode::Syntax
    };
    YamlError::new(
        code,
        e.info().to_string(),
        Some(Pos {
            line: to_u32(m.line()),
            column: to_u32(m.col() + 1),
        }),
    )
}

struct Builder<'a> {
    parser: Parser<'a, saphyr_parser::StrInput<'a>>,
}

impl<'a> Builder<'a> {
    fn next(&mut self) -> Result<(Event<'a>, Span), YamlError> {
        match self.parser.next_event() {
            Some(Ok(ev)) => Ok(ev),
            Some(Err(e)) => Err(scan_error(&e)),
            None => Err(YamlError::new(
                YamlErrorCode::Syntax,
                "unexpected end of input",
                None,
            )),
        }
    }

    /// The whole stream: exactly one document (or none: an empty file is a null document).
    fn document(mut self) -> Result<Node, YamlError> {
        let (ev, span) = self.next()?;
        if !matches!(ev, Event::StreamStart) {
            return Err(unexpected(&span));
        }
        let (ev, span) = self.next()?;
        let node = match ev {
            Event::StreamEnd => {
                return Ok(Node {
                    value: Value::Null,
                    pos: Pos { line: 1, column: 1 },
                })
            }
            Event::DocumentStart(_) => {
                let (ev, span) = self.next()?;
                let node = self.node(ev, span, 0)?;
                let (ev, span) = self.next()?;
                if !matches!(ev, Event::DocumentEnd) {
                    return Err(unexpected(&span));
                }
                node
            }
            _ => return Err(unexpected(&span)),
        };
        let (ev, span) = self.next()?;
        match ev {
            Event::StreamEnd => Ok(node),
            Event::DocumentStart(_) => Err(YamlError::new(
                YamlErrorCode::MultipleDocuments,
                "a protocol file holds one YAML document; a second one starts here",
                Some(pos_of(&span)),
            )),
            _ => Err(unexpected(&span)),
        }
    }

    /// One node starting with `ev`; `depth` is the number of collections it is inside.
    fn node(&mut self, ev: Event<'a>, span: Span, depth: usize) -> Result<Node, YamlError> {
        let pos = pos_of(&span);
        match ev {
            Event::Alias(_) => Err(alias_error(pos, "an alias (*)")),
            Event::Scalar(text, style, anchor, tag) => {
                check_props(anchor, tag.is_some(), pos)?;
                let value = if matches!(style, ScalarStyle::Plain) {
                    resolve_plain(&text)
                        .map_err(|m| YamlError::new(YamlErrorCode::Type, m, Some(pos)))?
                } else {
                    Value::Str(text.into_owned())
                };
                Ok(Node { value, pos })
            }
            Event::SequenceStart(anchor, tag) => {
                check_props(anchor, tag.is_some(), pos)?;
                check_depth(depth, pos)?;
                let mut items = Vec::new();
                loop {
                    let (ev, span) = self.next()?;
                    if matches!(ev, Event::SequenceEnd) {
                        break;
                    }
                    items.push(self.node(ev, span, depth + 1)?);
                }
                Ok(Node {
                    value: Value::Seq(items),
                    pos,
                })
            }
            Event::MappingStart(anchor, tag) => {
                check_props(anchor, tag.is_some(), pos)?;
                check_depth(depth, pos)?;
                let mut entries: Vec<Entry> = Vec::new();
                let mut seen: HashSet<String> = HashSet::new();
                loop {
                    let (ev, span) = self.next()?;
                    let key_pos = pos_of(&span);
                    let key = match ev {
                        Event::MappingEnd => break,
                        Event::Scalar(text, _, anchor, tag) => {
                            check_props(anchor, tag.is_some(), key_pos)?;
                            text.into_owned()
                        }
                        Event::Alias(_) => return Err(alias_error(key_pos, "an alias (*)")),
                        _ => {
                            return Err(YamlError::new(
                                YamlErrorCode::Syntax,
                                "a mapping key must be text, not a list or a mapping",
                                Some(key_pos),
                            ))
                        }
                    };
                    if !seen.insert(key.clone()) {
                        return Err(YamlError::new(
                            YamlErrorCode::DuplicateKey,
                            format!("the key \"{key}\" appears twice in this mapping"),
                            Some(key_pos),
                        ));
                    }
                    let (ev, span) = self.next()?;
                    let value = self.node(ev, span, depth + 1)?;
                    entries.push(Entry {
                        key,
                        key_pos,
                        value,
                    });
                }
                Ok(Node {
                    value: Value::Map(entries),
                    pos,
                })
            }
            _ => Err(unexpected(&span)),
        }
    }
}

fn unexpected(span: &Span) -> YamlError {
    YamlError::new(
        YamlErrorCode::Syntax,
        "unexpected YAML structure",
        Some(pos_of(span)),
    )
}

fn alias_error(pos: Pos, what: &str) -> YamlError {
    YamlError::new(
        YamlErrorCode::Alias,
        format!("{what} is not allowed in a protocol file; write the value out"),
        Some(pos),
    )
}

/// Anchors (`anchor` ≠ 0) and tags are rejected on every node, keys included.
fn check_props(anchor: usize, tagged: bool, pos: Pos) -> Result<(), YamlError> {
    if tagged {
        return Err(YamlError::new(
            YamlErrorCode::Tag,
            "tags (!…) are not allowed in a protocol file",
            Some(pos),
        ));
    }
    if anchor != 0 {
        return Err(alias_error(pos, "an anchor (&)"));
    }
    Ok(())
}

fn check_depth(depth: usize, pos: Pos) -> Result<(), YamlError> {
    if depth >= MAX_DEPTH {
        return Err(YamlError::new(
            YamlErrorCode::Depth,
            format!("lists and mappings are nested more than {MAX_DEPTH} deep"),
            Some(pos),
        ));
    }
    Ok(())
}

/// The YAML 1.2 core schema (§10.3.2) for a plain scalar. `Err` for an integer outside `i64`.
pub(crate) fn resolve_plain(s: &str) -> Result<Value, String> {
    match s {
        "" | "~" | "null" | "Null" | "NULL" => return Ok(Value::Null),
        "true" | "True" | "TRUE" => return Ok(Value::Bool(true)),
        "false" | "False" | "FALSE" => return Ok(Value::Bool(false)),
        ".inf" | ".Inf" | ".INF" | "+.inf" | "+.Inf" | "+.INF" => {
            return Ok(Value::Float(f64::INFINITY))
        }
        "-.inf" | "-.Inf" | "-.INF" => return Ok(Value::Float(f64::NEG_INFINITY)),
        ".nan" | ".NaN" | ".NAN" => return Ok(Value::Float(f64::NAN)),
        _ => {}
    }
    let out_of_range = || format!("the number {s} is out of range");
    let radix = |digits: &str, radix: u32| -> Option<Result<Value, String>> {
        (!digits.is_empty() && digits.chars().all(|c| c.is_digit(radix))).then(|| {
            i64::from_str_radix(digits, radix)
                .map(Value::Int)
                .map_err(|_| out_of_range())
        })
    };
    if let Some(r) = s.strip_prefix("0o").and_then(|d| radix(d, 8)) {
        return r;
    }
    if let Some(r) = s.strip_prefix("0x").and_then(|d| radix(d, 16)) {
        return r;
    }
    let unsigned = s.strip_prefix(['-', '+']).unwrap_or(s);
    if !unsigned.is_empty() && unsigned.bytes().all(|b| b.is_ascii_digit()) {
        return s.parse::<i64>().map(Value::Int).map_err(|_| out_of_range());
    }
    if is_core_float(unsigned) {
        return s
            .parse::<f64>()
            .map(Value::Float)
            .map_err(|_| out_of_range());
    }
    Ok(Value::Str(s.to_string()))
}

/// `(\.[0-9]+|[0-9]+(\.[0-9]*)?)([eE][-+]?[0-9]+)?` (the sign already removed).
fn is_core_float(s: &str) -> bool {
    let b = s.as_bytes();
    let digits = |mut i: usize| {
        let start = i;
        while i < b.len() && b[i].is_ascii_digit() {
            i += 1;
        }
        (i, i - start)
    };
    let (mut i, int_digits) = digits(0);
    if i < b.len() && b[i] == b'.' {
        let (j, frac_digits) = digits(i + 1);
        if int_digits == 0 && frac_digits == 0 {
            return false;
        }
        i = j;
    } else if int_digits == 0 {
        return false;
    }
    if i < b.len() && (b[i] == b'e' || b[i] == b'E') {
        i += 1;
        if i < b.len() && (b[i] == b'-' || b[i] == b'+') {
            i += 1;
        }
        let (j, exp_digits) = digits(i);
        if exp_digits == 0 {
            return false;
        }
        i = j;
    }
    i == b.len()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn plain_scalars_follow_the_core_schema() {
        let s = |t: &str| Value::Str(t.to_string());
        for (text, want) in [
            ("yes", s("yes")),
            ("no", s("no")),
            ("on", s("on")),
            ("1:20", s("1:20")),
            ("2026-11-28T14:05:00+01:00", s("2026-11-28T14:05:00+01:00")),
            ("DEC-000012", s("DEC-000012")),
            ("0b101", s("0b101")),
            ("1_000", s("1_000")),
            ("~", Value::Null),
            ("", Value::Null),
            ("Null", Value::Null),
            ("TRUE", Value::Bool(true)),
            ("false", Value::Bool(false)),
            ("12", Value::Int(12)),
            ("-12", Value::Int(-12)),
            ("+12", Value::Int(12)),
            ("012", Value::Int(12)),
            ("0o17", Value::Int(15)),
            ("0x1F", Value::Int(31)),
            ("1.5", Value::Float(1.5)),
            ("1.", Value::Float(1.0)),
            (".5", Value::Float(0.5)),
            ("-1e3", Value::Float(-1000.0)),
            ("-.inf", Value::Float(f64::NEG_INFINITY)),
            (".", s(".")),
            ("1e", s("1e")),
            ("0x", s("0x")),
            ("e5", s("e5")),
        ] {
            assert_eq!(resolve_plain(text), Ok(want), "{text:?}");
        }
        assert!(matches!(resolve_plain(".nan"), Ok(Value::Float(f)) if f.is_nan()));
        assert!(resolve_plain("99999999999999999999").is_err());
    }
}
