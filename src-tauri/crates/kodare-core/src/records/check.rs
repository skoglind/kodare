//! Reading a file's fields from its YAML: every problem is reported, with a stable [`Code`], its
//! path, line and column and a sentence.

use std::fmt;

use serde::Serialize;

use super::yaml::{self, Entry, Node, Pos, Value, YamlErrorCode};
use super::SCHEMA_VERSION;
use crate::time::is_time;

/// The serialised name is stable: the CLI's `--json`, the UI and the fixtures use it.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Code {
    /// Larger than 256 KiB.
    TooLarge,
    NotUtf8,
    YamlSyntax,
    YamlTag,
    YamlAlias,
    YamlDepth,
    YamlDuplicateKey,
    YamlMultipleDocuments,
    /// Git conflict markers: two versions of the file were merged into one, usually answers given
    /// on two machines.
    MergeConflict,
    /// Not the protocol name of this kind of file.
    BadFileName,
    MissingField,
    /// A value of the wrong YAML type; never converted.
    WrongType,
    /// Not known to the protocol, and not starting with `x_`.
    UnknownField,
    /// `schema_version` above 1: written for a newer Kodare.
    UnsupportedVersion,
    OutOfRange,
    /// `category`, `type`, `preview.kind`, …
    BadEnum,
    /// Not a decision's ID, or number 0.
    BadId,
    /// A question or option ID that is not `[a-z][a-z0-9_]{0,63}`.
    BadIdentifier,
    BadTaskId,
    /// Not an RFC 3339 time with an explicit offset.
    BadTime,
    /// Not 64 lowercase hex digits.
    BadHash,
    /// A `context.files` path that is empty, absolute, or has an empty, `.` or `..` component.
    BadPath,
    BadLanguage,
    /// Empty or whitespace only.
    EmptyText,
    TextTooLong,
    /// Tab and newline are allowed.
    ControlCharacter,
    TooFew,
    TooMany,
    /// The same entry twice in a list of IDs.
    Duplicate,
    /// `priority: blocking` without tasks in `blocking`, or `normal` with tasks.
    PriorityMismatch,
    /// Does not belong here: options on a `text` question, `superseded_by` on a withdrawal, …
    FieldNotAllowed,
    /// The options are not exactly `yes`, `no`.
    YesNoOptions,
    /// None of `option_ids`, `other_text`, `text`, `comment`.
    EmptyEntry,
    /// `answered_by: claude_auto` on a version other than 1.
    AutoAnswerVersion,
    /// In a task's text: what follows would be read as part of the block.
    OpenCodeBlock,
    // From here on: what a JSON Schema cannot express (`RUST_ONLY` in the consistency test).
    /// Differs from the file name or the decision.
    IdMismatch,
    /// Two questions, options, recommendations or answers with the same ID.
    DuplicateId,
    /// `min_select` > `max_select`, or `max_select` > the option count.
    SelectRange,
    /// `supersedes`, `related` or `superseded_by` naming the decision itself.
    SelfReference,
    UnknownQuestion,
    UnknownOption,
    /// Does not fit its question's type.
    RecommendationShape,
    /// Over the question's `max_length`.
    OverMaxLength,
    /// A line break in the answer to a one-line text question.
    NotMultiline,
    /// Does not fit its question's type.
    AnswerShape,
    /// A required question without an answer, or a listed optional one neither answered nor only
    /// commented.
    NotAnswered,
    /// `other_text` on a question without `allow_other`.
    OtherNotAllowed,
    /// `decision_sha256` differs from the decision file's hash.
    DecisionMismatch,
    /// `answer_version` differs from the number in the file name.
    VersionMismatch,
    /// A `claude_auto` answer that does not match the proposal it names.
    ProposalMismatch,
    /// Version n − 1 does not exist.
    Gap,
    /// Version n − 1 is not in the chain.
    ChainBroken,
    /// `replaces_sha256` is not the hash of version n − 1.
    ReplacesMismatch,
}

/// As serialised (`too_large`).
impl fmt::Display for Code {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match serde_json::to_value(self) {
            Ok(serde_json::Value::String(s)) => f.write_str(&s),
            _ => Err(fmt::Error),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Problem {
    pub code: Code,
    /// `questions[2].options[1].id`; empty for the whole file.
    pub path: String,
    pub message: String,
    /// 1-based, when known.
    pub line: Option<u32>,
    pub column: Option<u32>,
}

impl fmt::Display for Problem {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        if let (Some(line), Some(column)) = (self.line, self.column) {
            write!(f, "{line}:{column}: ")?;
        }
        if !self.path.is_empty() {
            write!(f, "{}: ", self.path)?;
        }
        write!(f, "{} ({})", self.message, self.code)
    }
}

#[derive(Clone, Copy)]
pub(crate) enum Limit {
    Chars(usize),
    Bytes(usize),
}

/// Any but tab and newline: C0, DEL, and C1, whose 8-bit CSI and OSC terminals may act on.
pub(crate) fn control_char(s: &str) -> bool {
    s.chars()
        .any(|c| (c < ' ' && c != '\t' && c != '\n') || ('\u{7f}'..='\u{9f}').contains(&c))
}

#[derive(Default)]
pub(crate) struct Cx {
    pub(crate) problems: Vec<Problem>,
}

impl Cx {
    pub(crate) fn push(
        &mut self,
        code: Code,
        path: &str,
        pos: Option<Pos>,
        message: impl Into<String>,
    ) {
        self.problems.push(Problem {
            code,
            path: path.to_owned(),
            message: message.into(),
            line: pos.map(|p| p.line),
            column: pos.map(|p| p.column),
        });
    }

    pub(crate) fn at(&mut self, code: Code, path: &str, node: &Node, message: impl Into<String>) {
        self.push(code, path, Some(node.pos), message);
    }

    pub(crate) fn finish<T>(self, value: Option<T>) -> Result<T, Vec<Problem>> {
        match value {
            Some(v) if self.problems.is_empty() => Ok(v),
            _ => {
                let mut problems = self.problems;
                if problems.is_empty() {
                    // Not reachable: every `None` comes with a problem. Kept so a slip never passes
                    // a file.
                    problems.push(Problem {
                        code: Code::WrongType,
                        path: String::new(),
                        message: "the file could not be read as this kind of protocol file".into(),
                        line: None,
                        column: None,
                    });
                }
                Err(problems)
            }
        }
    }
}

pub(crate) fn join(path: &str, key: &str) -> String {
    if path.is_empty() {
        key.to_owned()
    } else {
        format!("{path}.{key}")
    }
}

pub(crate) fn index(path: &str, i: usize) -> String {
    format!("{path}[{i}]")
}

fn type_name(v: &Value) -> &'static str {
    match v {
        Value::Null => "null",
        Value::Bool(_) => "a boolean",
        Value::Int(_) => "an integer",
        Value::Float(_) => "a number",
        Value::Str(_) => "a text",
        Value::Seq(_) => "a list",
        Value::Map(_) => "a mapping",
    }
}

pub(crate) fn wrong_type(cx: &mut Cx, path: &str, node: &Node, want: &str) {
    cx.at(
        Code::WrongType,
        path,
        node,
        format!("expected {want}, found {}", type_name(&node.value)),
    );
}

/// Its fields by name; unknown non-`x_` keys are reported.
pub(crate) struct Obj<'a> {
    path: String,
    pos: Pos,
    pub(crate) entries: &'a [Entry],
}

impl<'a> Obj<'a> {
    pub(crate) fn new(cx: &mut Cx, node: &'a Node, path: &str, known: &[&str]) -> Option<Obj<'a>> {
        let o = Obj::map(cx, node, path)?;
        o.unknown(cx, known);
        Some(o)
    }

    /// Reads `schema_version` first. `Err(())` for a file written for a newer Kodare: nothing else
    /// is checked then.
    pub(crate) fn file(
        cx: &mut Cx,
        node: &'a Node,
        known: &[&str],
    ) -> Result<(Obj<'a>, Option<u32>), ()> {
        let o = Obj::map(cx, node, "").ok_or(())?;
        let version = o.schema_version(cx)?;
        o.unknown(cx, known);
        Ok((o, version))
    }

    fn map(cx: &mut Cx, node: &'a Node, path: &str) -> Option<Obj<'a>> {
        let Value::Map(entries) = &node.value else {
            wrong_type(cx, path, node, "a mapping");
            return None;
        };
        Some(Obj {
            path: path.to_owned(),
            pos: node.pos,
            entries,
        })
    }

    fn unknown(&self, cx: &mut Cx, known: &[&str]) {
        for e in self.entries {
            if !known.contains(&e.key.as_str()) && !e.key.starts_with("x_") {
                cx.push(
                    Code::UnknownField,
                    &join(&self.path, &e.key),
                    Some(e.key_pos),
                    format!(
                        "unknown field \"{}\" (fields of your own start with x_)",
                        e.key
                    ),
                );
            }
        }
    }

    pub(crate) fn path(&self, key: &str) -> String {
        join(&self.path, key)
    }

    pub(crate) fn get(&self, key: &str) -> Option<&'a Node> {
        self.entries.iter().find(|e| e.key == key).map(|e| &e.value)
    }

    pub(crate) fn has(&self, key: &str) -> bool {
        self.get(key).is_some()
    }

    pub(crate) fn req(&self, cx: &mut Cx, key: &str) -> Option<&'a Node> {
        let node = self.get(key);
        if node.is_none() {
            self.missing(cx, key, "");
        }
        node
    }

    pub(crate) fn missing(&self, cx: &mut Cx, key: &str, why: &str) {
        cx.push(
            Code::MissingField,
            &self.path(key),
            Some(self.pos),
            format!("the field \"{key}\" is missing{why}"),
        );
    }

    pub(crate) fn not_allowed(&self, cx: &mut Cx, key: &str, why: &str) {
        if let Some(e) = self.entries.iter().find(|e| e.key == key) {
            cx.push(
                Code::FieldNotAllowed,
                &self.path(key),
                Some(e.key_pos),
                format!("\"{key}\" is not allowed {why}"),
            );
        }
    }

    // `req_*` report a missing field, `opt_*` accept its absence.

    pub(crate) fn req_text(&self, cx: &mut Cx, key: &str, limit: Limit) -> Option<String> {
        self.req(cx, key)
            .and_then(|n| text(cx, n, &self.path(key), limit))
    }

    pub(crate) fn opt_text(&self, cx: &mut Cx, key: &str, limit: Limit) -> Option<String> {
        self.get(key)
            .and_then(|n| text(cx, n, &self.path(key), limit))
    }

    pub(crate) fn req_fmt(&self, cx: &mut Cx, key: &str, f: Format) -> Option<String> {
        self.req(cx, key)
            .and_then(|n| formatted(cx, n, &self.path(key), f))
    }

    pub(crate) fn opt_fmt(&self, cx: &mut Cx, key: &str, f: Format) -> Option<String> {
        self.get(key)
            .and_then(|n| formatted(cx, n, &self.path(key), f))
    }

    pub(crate) fn req_int(&self, cx: &mut Cx, key: &str, min: i64, max: i64) -> Option<i64> {
        self.req(cx, key)
            .and_then(|n| int(cx, n, &self.path(key), min, max))
    }

    pub(crate) fn opt_int(&self, cx: &mut Cx, key: &str, min: i64, max: i64) -> Option<i64> {
        self.get(key)
            .and_then(|n| int(cx, n, &self.path(key), min, max))
    }

    pub(crate) fn opt_bool(&self, cx: &mut Cx, key: &str) -> Option<bool> {
        let node = self.get(key)?;
        match node.value {
            Value::Bool(b) => Some(b),
            _ => {
                wrong_type(cx, &self.path(key), node, "true or false");
                None
            }
        }
    }

    pub(crate) fn req_enum<T: Copy>(
        &self,
        cx: &mut Cx,
        key: &str,
        values: &[(&str, T)],
    ) -> Option<T> {
        let node = self.req(cx, key)?;
        enumerated(cx, node, &self.path(key), values)
    }

    /// `Err(())`: the file is for a newer Kodare.
    fn schema_version(&self, cx: &mut Cx) -> Result<Option<u32>, ()> {
        let Some(node) = self.req(cx, "schema_version") else {
            return Ok(None);
        };
        match node.value {
            Value::Int(n) if n > i64::from(SCHEMA_VERSION) => {
                cx.at(
                    Code::UnsupportedVersion,
                    "schema_version",
                    node,
                    format!("schema_version {n} needs a newer Kodare (this one reads version 1)"),
                );
                Err(())
            }
            _ => Ok(int(cx, node, "schema_version", 1, 1).map(|_| SCHEMA_VERSION)),
        }
    }
}

/// What a text must be: checked by `ok`, else `code` with "is not `what`".
#[derive(Clone, Copy)]
pub(crate) struct Format {
    pub(crate) ok: fn(&str) -> bool,
    pub(crate) code: Code,
    pub(crate) what: &'static str,
}

pub(crate) const TIME: Format = Format {
    ok: is_time,
    code: Code::BadTime,
    what: "an RFC 3339 time with an offset, such as 2026-11-28T14:05:00+01:00",
};

pub(crate) fn formatted(cx: &mut Cx, node: &Node, path: &str, f: Format) -> Option<String> {
    let Value::Str(s) = &node.value else {
        wrong_type(cx, path, node, "a text");
        return None;
    };
    if !(f.ok)(s) {
        cx.at(
            f.code,
            path,
            node,
            format!("\"{}\" is not {}", shorten(s), f.what),
        );
    }
    Some(s.clone())
}

pub(crate) fn enumerated<T: Copy>(
    cx: &mut Cx,
    node: &Node,
    path: &str,
    values: &[(&str, T)],
) -> Option<T> {
    let Value::Str(s) = &node.value else {
        wrong_type(cx, path, node, "a text");
        return None;
    };
    let found = values.iter().find(|(n, _)| n == s).map(|&(_, v)| v);
    if found.is_none() {
        let names: Vec<&str> = values.iter().map(|(n, _)| *n).collect();
        cx.at(
            Code::BadEnum,
            path,
            node,
            format!("\"{}\" is not one of {}", shorten(s), names.join(", ")),
        );
    }
    found
}

pub(crate) fn shorten(s: &str) -> String {
    let mut out: String = s.chars().take(80).collect();
    if out.len() < s.len() {
        out.push('…');
    }
    out.escape_debug().to_string()
}

pub(crate) fn text(cx: &mut Cx, node: &Node, path: &str, limit: Limit) -> Option<String> {
    let Value::Str(s) = &node.value else {
        wrong_type(cx, path, node, "a text");
        return None;
    };
    if s.trim().is_empty() {
        cx.at(Code::EmptyText, path, node, "the text is empty");
    }
    if control_char(s) {
        cx.at(
            Code::ControlCharacter,
            path,
            node,
            "the text contains a control character (only tab and line breaks are allowed)",
        );
    }
    match limit {
        Limit::Chars(max) if s.chars().count() > max => cx.at(
            Code::TextTooLong,
            path,
            node,
            format!("the text is longer than {max} characters"),
        ),
        Limit::Bytes(max) if s.len() > max => cx.at(
            Code::TextTooLong,
            path,
            node,
            format!("the text is longer than {} KiB", max / 1024),
        ),
        _ => {}
    }
    Some(s.clone())
}

pub(crate) fn int(cx: &mut Cx, node: &Node, path: &str, min: i64, max: i64) -> Option<i64> {
    let Value::Int(n) = node.value else {
        wrong_type(cx, path, node, "an integer");
        return None;
    };
    if n < min || n > max {
        let range = if max == i64::MAX {
            format!("at least {min}")
        } else {
            format!("{min}..{max}")
        };
        cx.at(
            Code::OutOfRange,
            path,
            node,
            format!("{n} is outside {range}"),
        );
    }
    Some(n)
}

/// A wrong number of entries is reported, and the list read anyway.
pub(crate) fn list<'a>(
    cx: &mut Cx,
    node: &'a Node,
    path: &str,
    min: usize,
    max: usize,
    what: &str,
) -> Option<&'a [Node]> {
    let Value::Seq(items) = &node.value else {
        wrong_type(cx, path, node, "a list");
        return None;
    };
    if items.len() < min {
        cx.at(
            Code::TooFew,
            path,
            node,
            format!("at least {min} {what} needed, found {}", items.len()),
        );
    } else if items.len() > max {
        cx.at(
            Code::TooMany,
            path,
            node,
            format!("at most {max} {what} allowed, found {}", items.len()),
        );
    }
    Some(items)
}

/// A parser error becomes the only problem. Conflict markers never parse as YAML at the start of a
/// line, so a valid file is never taken for [`Code::MergeConflict`].
pub fn parse(bytes: &[u8]) -> Result<Node, Vec<Problem>> {
    yaml::parse_node(bytes).map_err(|e| {
        if !matches!(e.code, YamlErrorCode::TooLarge | YamlErrorCode::NotUtf8) {
            if let Some(line) = conflict_marker(bytes) {
                return vec![Problem {
                    code: Code::MergeConflict,
                    path: String::new(),
                    message: "Git conflict markers: two versions of this file were merged into one (answers \
                              given on two machines?); keep one version, see the README's \"Two machines\""
                        .into(),
                    line: Some(line),
                    column: Some(1),
                }];
            }
        }
        let code = match e.code {
            YamlErrorCode::TooLarge => Code::TooLarge,
            YamlErrorCode::NotUtf8 => Code::NotUtf8,
            YamlErrorCode::Tag => Code::YamlTag,
            YamlErrorCode::Alias => Code::YamlAlias,
            YamlErrorCode::Depth => Code::YamlDepth,
            YamlErrorCode::DuplicateKey => Code::YamlDuplicateKey,
            YamlErrorCode::MultipleDocuments => Code::YamlMultipleDocuments,
            // From the parser alone, `type` is an integer outside 64 bits.
            YamlErrorCode::Type => Code::OutOfRange,
            YamlErrorCode::Syntax => Code::YamlSyntax,
        };
        vec![Problem {
            code,
            path: e.path.clone().unwrap_or_default(),
            message: e.message,
            line: e.line,
            column: e.column,
        }]
    })
}

/// 1-based; only when there is a `<<<<<<<` line and a `>>>>>>>` line.
pub fn conflict_marker(bytes: &[u8]) -> Option<u32> {
    fn marker(line: &[u8], c: u8) -> bool {
        line.len() >= 7
            && line[..7].iter().all(|&b| b == c)
            && matches!(line.get(7), None | Some(b' ' | b'\r' | b'\t'))
    }
    let mut first = None;
    let (mut open, mut close) = (false, false);
    for (i, line) in bytes.split(|&b| b == b'\n').enumerate() {
        let (o, c) = (marker(line, b'<'), marker(line, b'>'));
        let other = marker(line, b'=') || marker(line, b'|');
        if o || c || other {
            first.get_or_insert(u32::try_from(i + 1).unwrap_or(u32::MAX));
        }
        open |= o;
        close |= c;
    }
    first.filter(|_| open && close)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// An answer given on two machines and merged by Git.
    #[test]
    fn a_merge_conflict_is_named_and_a_text_that_looks_like_one_is_not() {
        let diff3 = "a: 1\r\n<<<<<<< ours\r\nb: 1\r\n||||||| base\r\nb: 0\r\n=======\r\nb: 2\r\n>>>>>>>\r\n";
        for merged in [
            "a: 1\n<<<<<<< HEAD\nb: 1\n=======\nb: 2\n>>>>>>> x\n",
            diff3,
        ] {
            let problems = parse(merged.as_bytes()).unwrap_err();
            assert_eq!(problems.len(), 1);
            assert_eq!(problems[0].code, Code::MergeConflict);
            assert_eq!(problems[0].line, Some(2));
        }
        for not in [
            "a: |\n  <<<<<<< x\n  >>>>>>> y\n",
            "<<<<<<<< x\n>>>>>>>> y\n",
            "=======\n",
            "<<<<<<< x\nb: 1\n",
        ] {
            assert_eq!(conflict_marker(not.as_bytes()), None, "{not:?}");
        }
    }
}
