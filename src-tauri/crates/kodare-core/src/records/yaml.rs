//! The one safe YAML entry for the files of `decisions/` and `tasks/`. Untrusted input: at most [`MAX_BYTES`], one
//! document, no tags, anchors or aliases (a "billion laughs" file fails at its first anchor),
//! nesting at most [`MAX_DEPTH`], unique scalar keys. Plain scalars follow the YAML 1.2 core schema
//! (`yes` and `no` stay strings); values are never converted. The limits are ours and do not depend
//! on the parser's options.

mod scalar;

use std::collections::HashSet;
use std::fmt;

use saphyr_parser::{Event, Parser, ScalarStyle, ScanError, Span};

pub(crate) use scalar::{flow_scalar, scalar};

/// 256 KiB.
pub const MAX_BYTES: usize = 256 * 1024;

/// Of sequences and mappings; the top-level mapping is depth 1.
pub const MAX_DEPTH: usize = 64;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum YamlErrorCode {
    TooLarge,
    /// UTF-16 files included.
    NotUtf8,
    /// `!foo`, `!!python/object`, `!!str`, `!`.
    Tag,
    /// `&a` or `*a`.
    Alias,
    Depth,
    DuplicateKey,
    /// Also a sequence or mapping used as a key.
    Syntax,
    /// `---` after the first.
    MultipleDocuments,
    /// Well-formed, but not what the target takes: a missing field, a number for a string, an
    /// integer out of range.
    Type,
}

/// Line and column are 1-based, in characters; for `type` errors with the path to the value.
#[derive(Debug, Clone, PartialEq, Eq)]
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

/// 1-based; columns count characters.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Pos {
    pub line: u32,
    pub column: u32,
}

/// With the position where it starts.
#[derive(Debug, Clone, PartialEq)]
pub struct Node {
    pub value: Value,
    pub pos: Pos,
}

/// Of the YAML 1.2 core schema. Mapping keys are the scalars' text, in the file's order.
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

#[derive(Debug, Clone, PartialEq)]
pub struct Entry {
    pub key: String,
    pub key_pos: Pos,
    pub value: Node,
}

/// For validation that reports every problem with its position.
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

/// 1-based; `bytes[..offset]` is valid UTF-8.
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
    // The scanner stops at 255 nested flow collections by itself, sometimes before our own limit
    // sees the 65th, as it reads ahead: the same problem, so the same code.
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

    /// Exactly one document, or none: an empty file is a null document.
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

    /// `depth`: how many collections it is inside.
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

/// Rejected on every node, keys included. `anchor` 0: none.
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

/// By the YAML 1.2 core schema. `Err` for an integer outside `i64`.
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

/// `(\.[0-9]+|[0-9]+(\.[0-9]*)?)([eE][-+]?[0-9]+)?`, the sign already removed.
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
