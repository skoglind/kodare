//! The one validator of decision-protocol files (T-M6-01, AC-M6-03, AC-M6-04, REQ-DEC-02..06): decision protocol
//! §3–§7 as code. Every file goes through [`crate::decisions::yaml::parse_node`] (T-DEC-03); the tree is then walked
//! by hand, so **every** problem is reported — with a stable [`Code`], a path such as `questions[2].options[1].id`,
//! the line and column where it is, and a sentence — not only the first.
//!
//! - [`validate_decision`]: a decision file on its own (§4.6).
//! - [`validate_answer`]: an answer version against its decision and the decision file's hash (§5.1–§5.3).
//! - [`validate_proposal`] / [`validate_closure`]: a proposal (§7.2) or a closure file (§6) against the decision's
//!   hash (and, for a proposal, the decision).
//! - [`validate_used`]: Claude's used mark (§6a, T-INV-50) against the decision's hash; whether it names the active
//!   answer is the folder's question (`status`).
//! - [`check_auto_answer`]: an `answered_by: claude_auto` answer against the proposal it claims to accept (§7.3).
//! - [`answer_chain`]: which answer version is active, replaced or invalid (§5.4, D-158).
//!
//! The published JSON Schemas (`decisions/schema/*.schema.json`) express every rule whose code is not in
//! [`RUST_ONLY`]; `tests/schema_consistency.rs` holds both to the same fixture corpus.

use std::collections::HashSet;
use std::fmt;

use serde::Serialize;
use sha2::{Digest, Sha256};

use super::model::{
    is_decision_id, Answer, AnsweredBy, Category, Closure, ClosureStatus, Context, Decision,
    FileKind, FileLink, FileName, Preview, PreviewKind, Priority, Proposal, Question,
    QuestionAnswer, QuestionKind, QuestionOption, Recommendation, UsedMark, SCHEMA_VERSION,
};
use super::yaml::{self, Entry, Node, Pos, Value, YamlErrorCode};

/// Why a file is invalid; the serialised name is stable (the CLI's `--json`, the UI, the fixture corpus).
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Code {
    // The safe parser (T-DEC-03).
    /// Larger than 256 KiB.
    TooLarge,
    NotUtf8,
    YamlSyntax,
    YamlTag,
    YamlAlias,
    YamlDepth,
    YamlDuplicateKey,
    YamlMultipleDocuments,
    /// Git conflict markers (`<<<<<<<`, `=======`, `>>>>>>>` at the start of a line): two versions of the file were
    /// merged into one, usually answers given on two machines (T-INV-49, WB-23).
    MergeConflict,
    // The file name.
    /// The name is not the protocol name of this kind of file.
    BadFileName,
    // Shape.
    MissingField,
    /// A value of the wrong YAML type (a number for a text, a list for a mapping); never converted.
    WrongType,
    /// A field the protocol does not know, not starting with `x_`.
    UnknownField,
    /// `schema_version` above 1: written for a newer Kodare.
    UnsupportedVersion,
    /// An integer outside its range.
    OutOfRange,
    /// A value outside its enumeration (`category`, `type`, `preview.kind`, …).
    BadEnum,
    // Formats.
    /// Not `DEC-NNNNNN` (or `DEC-000000`).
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
    // Text.
    /// Empty or whitespace only.
    EmptyText,
    TextTooLong,
    /// NUL or another C0 control other than tab and newline.
    ControlCharacter,
    // Lists.
    TooFew,
    TooMany,
    /// The same entry twice in a list of IDs.
    Duplicate,
    // Rules between fields of one object.
    /// `priority: blocking` without tasks in `blocking`, or `normal` with tasks.
    PriorityMismatch,
    /// A field that does not belong here (options on a `text` question, `language` on a markdown preview,
    /// `replaces_sha256` in version 1, `superseded_by` on a withdrawal, …).
    FieldNotAllowed,
    /// A `yes_no` question whose options are not exactly `yes`, `no`.
    YesNoOptions,
    /// An answer entry with none of `option_ids`, `other_text`, `text`, `comment`.
    EmptyEntry,
    /// `answered_by: claude_auto` on a version other than 1.
    AutoAnswerVersion,
    // Rules a JSON Schema cannot express (RUST_ONLY).
    /// `id` / `decision_id` differs from the file name (or the decision).
    IdMismatch,
    /// Two questions, two options of a question, two recommendations or two answers with the same ID.
    DuplicateId,
    /// `min_select` > `max_select`, or `max_select` > the option count.
    SelectRange,
    /// `supersedes`, `related` or `superseded_by` naming the decision itself.
    SelfReference,
    UnknownQuestion,
    UnknownOption,
    /// A recommendation that does not fit its question's type (§4.5).
    RecommendationShape,
    /// A text over the question's `max_length`.
    OverMaxLength,
    /// A line break in the answer to a one-line text question.
    NotMultiline,
    /// An answer entry that does not fit its question's type (§5.3).
    AnswerShape,
    /// A required question without an answer, or a listed optional one neither answered nor only commented.
    NotAnswered,
    /// `other_text` on a question without `allow_other`.
    OtherNotAllowed,
    /// `decision_sha256` differs from the decision file's hash.
    DecisionMismatch,
    /// `answer_version` differs from the number in the file name.
    VersionMismatch,
    /// A `claude_auto` answer that does not match the proposal it names.
    ProposalMismatch,
    // The answer chain (§5.4).
    /// Version n − 1 does not exist.
    Gap,
    /// Version n − 1 is not in the chain.
    ChainBroken,
    /// `replaces_sha256` is not the hash of version n − 1.
    ReplacesMismatch,
}

impl Code {
    /// The code as serialised.
    pub fn as_str(self) -> &'static str {
        match self {
            Code::TooLarge => "too_large",
            Code::NotUtf8 => "not_utf8",
            Code::YamlSyntax => "yaml_syntax",
            Code::YamlTag => "yaml_tag",
            Code::YamlAlias => "yaml_alias",
            Code::YamlDepth => "yaml_depth",
            Code::YamlDuplicateKey => "yaml_duplicate_key",
            Code::YamlMultipleDocuments => "yaml_multiple_documents",
            Code::MergeConflict => "merge_conflict",
            Code::BadFileName => "bad_file_name",
            Code::MissingField => "missing_field",
            Code::WrongType => "wrong_type",
            Code::UnknownField => "unknown_field",
            Code::UnsupportedVersion => "unsupported_version",
            Code::OutOfRange => "out_of_range",
            Code::BadEnum => "bad_enum",
            Code::BadId => "bad_id",
            Code::BadIdentifier => "bad_identifier",
            Code::BadTaskId => "bad_task_id",
            Code::BadTime => "bad_time",
            Code::BadHash => "bad_hash",
            Code::BadPath => "bad_path",
            Code::BadLanguage => "bad_language",
            Code::EmptyText => "empty_text",
            Code::TextTooLong => "text_too_long",
            Code::ControlCharacter => "control_character",
            Code::TooFew => "too_few",
            Code::TooMany => "too_many",
            Code::Duplicate => "duplicate",
            Code::PriorityMismatch => "priority_mismatch",
            Code::FieldNotAllowed => "field_not_allowed",
            Code::YesNoOptions => "yes_no_options",
            Code::EmptyEntry => "empty_entry",
            Code::AutoAnswerVersion => "auto_answer_version",
            Code::IdMismatch => "id_mismatch",
            Code::DuplicateId => "duplicate_id",
            Code::SelectRange => "select_range",
            Code::SelfReference => "self_reference",
            Code::UnknownQuestion => "unknown_question",
            Code::UnknownOption => "unknown_option",
            Code::RecommendationShape => "recommendation_shape",
            Code::OverMaxLength => "over_max_length",
            Code::NotMultiline => "not_multiline",
            Code::AnswerShape => "answer_shape",
            Code::NotAnswered => "not_answered",
            Code::OtherNotAllowed => "other_not_allowed",
            Code::DecisionMismatch => "decision_mismatch",
            Code::VersionMismatch => "version_mismatch",
            Code::ProposalMismatch => "proposal_mismatch",
            Code::Gap => "gap",
            Code::ChainBroken => "chain_broken",
            Code::ReplacesMismatch => "replaces_mismatch",
        }
    }

    /// The code with the serialised name `s`.
    pub fn parse(s: &str) -> Option<Code> {
        ALL.iter().copied().find(|c| c.as_str() == s)
    }
}

impl fmt::Display for Code {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.as_str())
    }
}

/// Every code.
pub const ALL: &[Code] = &[
    Code::TooLarge,
    Code::NotUtf8,
    Code::YamlSyntax,
    Code::YamlTag,
    Code::YamlAlias,
    Code::YamlDepth,
    Code::YamlDuplicateKey,
    Code::YamlMultipleDocuments,
    Code::MergeConflict,
    Code::BadFileName,
    Code::MissingField,
    Code::WrongType,
    Code::UnknownField,
    Code::UnsupportedVersion,
    Code::OutOfRange,
    Code::BadEnum,
    Code::BadId,
    Code::BadIdentifier,
    Code::BadTaskId,
    Code::BadTime,
    Code::BadHash,
    Code::BadPath,
    Code::BadLanguage,
    Code::EmptyText,
    Code::TextTooLong,
    Code::ControlCharacter,
    Code::TooFew,
    Code::TooMany,
    Code::Duplicate,
    Code::PriorityMismatch,
    Code::FieldNotAllowed,
    Code::YesNoOptions,
    Code::EmptyEntry,
    Code::AutoAnswerVersion,
    Code::IdMismatch,
    Code::DuplicateId,
    Code::SelectRange,
    Code::SelfReference,
    Code::UnknownQuestion,
    Code::UnknownOption,
    Code::RecommendationShape,
    Code::OverMaxLength,
    Code::NotMultiline,
    Code::AnswerShape,
    Code::NotAnswered,
    Code::OtherNotAllowed,
    Code::DecisionMismatch,
    Code::VersionMismatch,
    Code::ProposalMismatch,
    Code::Gap,
    Code::ChainBroken,
    Code::ReplacesMismatch,
];

/// The rules a JSON Schema cannot express — they need the file name, another part of the file by ID, another file
/// or a hash (T-M6-01's `rust_only` table). A file breaking only these passes the published schema; the consistency
/// test checks exactly that. Every other code (except the parser's and `bad_file_name`) is in the schemas too.
pub const RUST_ONLY: &[(Code, &str)] = &[
    (Code::BadFileName, "the file name"),
    (Code::IdMismatch, "id / decision_id against the file name"),
    (
        Code::VersionMismatch,
        "answer_version against the file name",
    ),
    (Code::DuplicateId, "uniqueness of objects by their id field"),
    (
        Code::SelectRange,
        "min_select / max_select against each other and the option count",
    ),
    (
        Code::SelfReference,
        "supersedes / related / superseded_by against the own id",
    ),
    (
        Code::UnknownQuestion,
        "question_id against the decision's questions",
    ),
    (
        Code::UnknownOption,
        "option_ids against the question's options",
    ),
    (
        Code::RecommendationShape,
        "a recommendation against its question's type",
    ),
    (
        Code::OverMaxLength,
        "a text against its question's max_length",
    ),
    (
        Code::NotMultiline,
        "a line break against its question's multiline",
    ),
    (
        Code::AnswerShape,
        "an answer entry against its question's type",
    ),
    (Code::NotAnswered, "required questions answered (§5.3)"),
    (
        Code::OtherNotAllowed,
        "other_text against the question's allow_other",
    ),
    (
        Code::DecisionMismatch,
        "decision_sha256 against the decision file",
    ),
    (
        Code::ProposalMismatch,
        "a claude_auto answer against its proposal file",
    ),
    (Code::Gap, "the answer chain across files"),
    (Code::ChainBroken, "the answer chain across files"),
    (Code::ReplacesMismatch, "the answer chain across files"),
];

/// One problem in a file.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Problem {
    pub code: Code,
    /// Where in the file: `questions[2].options[1].id`; empty for the whole file.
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

/// The SHA-256 of `bytes` as 64 lowercase hex digits (§2).
pub fn sha256_hex(bytes: &[u8]) -> String {
    Sha256::digest(bytes)
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect()
}

// ---- Limits (§3) ----------------------------------------------------------------------------------------------------

/// `title`, in characters.
pub const MAX_TITLE: usize = 200;
/// `header`, in characters.
pub const MAX_HEADER: usize = 16;
/// `label`, `prompt`, `placeholder`, `file.note`, in characters.
pub const MAX_SHORT: usize = 1000;
/// Every other text field, in UTF-8 bytes.
pub const MAX_TEXT_BYTES: usize = 16 * 1024;
/// `preview.content`, in UTF-8 bytes.
pub const MAX_PREVIEW_BYTES: usize = 32 * 1024;
/// Questions per decision.
pub const MAX_QUESTIONS: usize = 20;
/// Options per choice question.
pub const MAX_OPTIONS: usize = 20;
/// Entries in `blocking`, `related`, `supersedes`, `context.files`.
pub const MAX_LIST: usize = 50;
/// The largest `max_length` of a text question (characters); also its default.
pub const MAX_TEXT_LENGTH: u32 = 16384;
/// `countdown_seconds` of an accepted proposal.
pub const COUNTDOWN_SECONDS: (i64, i64) = (3, 120);
/// The highest answer version.
pub const MAX_ANSWER_VERSION: i64 = 9999;

#[derive(Clone, Copy)]
pub(crate) enum Limit {
    Chars(usize),
    Bytes(usize),
}

const TITLE: Limit = Limit::Chars(MAX_TITLE);
const HEADER: Limit = Limit::Chars(MAX_HEADER);
const SHORT: Limit = Limit::Chars(MAX_SHORT);
const TEXT: Limit = Limit::Bytes(MAX_TEXT_BYTES);
const PREVIEW: Limit = Limit::Bytes(MAX_PREVIEW_BYTES);
/// An answer's or recommendation's `text`: at most the largest `max_length`.
const ANSWER_TEXT: Limit = Limit::Chars(MAX_TEXT_LENGTH as usize);

// ---- Formats (§2, §3) -----------------------------------------------------------------------------------------------

fn is_identifier(s: &str) -> bool {
    let b = s.as_bytes();
    !b.is_empty()
        && b.len() <= 64
        && b[0].is_ascii_lowercase()
        && b.iter()
            .all(|&c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == b'_')
}

fn is_task_id(s: &str) -> bool {
    let b = s.as_bytes();
    !b.is_empty()
        && b.len() <= 64
        && b[0].is_ascii_alphanumeric()
        && b.iter()
            .all(|&c| c.is_ascii_alphanumeric() || matches!(c, b'.' | b'_' | b'-'))
}

fn is_hash(s: &str) -> bool {
    s.len() == 64
        && s.bytes()
            .all(|c| c.is_ascii_digit() || (b'a'..=b'f').contains(&c))
}

fn is_language(s: &str) -> bool {
    (1..=32).contains(&s.len())
        && s.bytes().all(|c| {
            c.is_ascii_lowercase() || c.is_ascii_digit() || matches!(c, b'_' | b'+' | b'#' | b'-')
        })
}

/// `YYYY-MM-DDTHH:MM:SS[.f…](Z|±HH:MM)`, fields in range (the schema's pattern; the day is not checked against the
/// month).
pub fn is_time(s: &str) -> bool {
    let b = s.as_bytes();
    let num = |i: usize, n: usize| -> Option<u32> {
        let d = b.get(i..i + n)?;
        d.iter()
            .all(u8::is_ascii_digit)
            .then(|| d.iter().fold(0, |a, &c| a * 10 + u32::from(c - b'0')))
    };
    let at = |i: usize, c: u8| b.get(i) == Some(&c);
    let date_time = (|| {
        let (_, mo, d) = (num(0, 4)?, num(5, 2)?, num(8, 2)?);
        let (h, mi, sec) = (num(11, 2)?, num(14, 2)?, num(17, 2)?);
        let seps = at(4, b'-') && at(7, b'-') && at(10, b'T') && at(13, b':') && at(16, b':');
        Some(
            seps && (1..=12).contains(&mo)
                && (1..=31).contains(&d)
                && h <= 23
                && mi <= 59
                && sec <= 60,
        )
    })();
    if date_time != Some(true) {
        return false;
    }
    let mut i = 19;
    if at(i, b'.') {
        let digits = b[i + 1..].iter().take_while(|c| c.is_ascii_digit()).count();
        if digits == 0 {
            return false;
        }
        i += 1 + digits;
    }
    match b.get(i) {
        Some(b'Z') => i + 1 == b.len(),
        Some(b'+' | b'-') => {
            i + 6 == b.len()
                && at(i + 3, b':')
                && num(i + 1, 2).is_some_and(|h| h <= 23)
                && num(i + 4, 2).is_some_and(|m| m <= 59)
        }
        _ => false,
    }
}

/// A `context.files` path (§4.2): relative, `/`-separated, no empty, `.` or `..` component, no NUL.
fn is_project_path(s: &str) -> bool {
    !s.is_empty()
        && !s.contains('\0')
        && s.split('/').all(|c| !c.is_empty() && c != "." && c != "..")
}

/// A C0 control other than tab and newline, DEL, or a C1 control (U+0080–U+009F: 8-bit CSI, OSC, … which terminals
/// may act on; SEC-17).
pub(crate) fn control_char(s: &str) -> bool {
    s.chars()
        .any(|c| (c < ' ' && c != '\t' && c != '\n') || ('\u{7f}'..='\u{9f}').contains(&c))
}

// ---- The walker -----------------------------------------------------------------------------------------------------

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
                    // Not reachable: every `None` comes with a problem. Kept so a slip never passes a file.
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

/// A mapping being read: its fields by name, with unknown non-`x_` keys reported.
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

    /// A whole file's mapping: its `schema_version` first, then the unknown fields — none are reported for a file
    /// written for a newer Kodare. `Err(())` for such a file (nothing else is checked then).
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

    fn has(&self, key: &str) -> bool {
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

    // Typed fields: `req_*` report a missing field, `opt_*` accept its absence.

    pub(crate) fn req_text(&self, cx: &mut Cx, key: &str, limit: Limit) -> Option<String> {
        self.req(cx, key)
            .and_then(|n| text(cx, n, &self.path(key), limit))
    }

    fn opt_text(&self, cx: &mut Cx, key: &str, limit: Limit) -> Option<String> {
        self.get(key)
            .and_then(|n| text(cx, n, &self.path(key), limit))
    }

    pub(crate) fn req_fmt(&self, cx: &mut Cx, key: &str, f: Format) -> Option<String> {
        self.req(cx, key)
            .and_then(|n| formatted(cx, n, &self.path(key), f))
    }

    fn opt_fmt(&self, cx: &mut Cx, key: &str, f: Format) -> Option<String> {
        self.get(key)
            .and_then(|n| formatted(cx, n, &self.path(key), f))
    }

    fn req_int(&self, cx: &mut Cx, key: &str, min: i64, max: i64) -> Option<i64> {
        self.req(cx, key)
            .and_then(|n| int(cx, n, &self.path(key), min, max))
    }

    fn opt_int(&self, cx: &mut Cx, key: &str, min: i64, max: i64) -> Option<i64> {
        self.get(key)
            .and_then(|n| int(cx, n, &self.path(key), min, max))
    }

    fn opt_bool(&self, cx: &mut Cx, key: &str) -> Option<bool> {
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
        let path = self.path(key);
        let Value::Str(s) = &node.value else {
            wrong_type(cx, &path, node, "a text");
            return None;
        };
        let found = values.iter().find(|(name, _)| name == s).map(|&(_, v)| v);
        if found.is_none() {
            let names: Vec<&str> = values.iter().map(|(n, _)| *n).collect();
            cx.at(
                Code::BadEnum,
                &path,
                node,
                format!("\"{s}\" is not one of {}", names.join(", ")),
            );
        }
        found
    }

    /// The `schema_version` field: `Err(())` when the file is for a newer Kodare (nothing else is checked then).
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

#[derive(Clone, Copy)]
pub(crate) enum Format {
    DecisionId,
    Identifier,
    TaskId,
    Time,
    Hash,
    Path,
    Language,
}

pub(crate) fn formatted(cx: &mut Cx, node: &Node, path: &str, f: Format) -> Option<String> {
    let Value::Str(s) = &node.value else {
        wrong_type(cx, path, node, "a text");
        return None;
    };
    let (ok, code, what) = match f {
        Format::DecisionId => (is_decision_id(s), Code::BadId, "a decision ID DEC-NNNNNN"),
        Format::Identifier => (
            is_identifier(s),
            Code::BadIdentifier,
            "an ID of a-z, 0-9 and _, starting with a letter, at most 64 characters",
        ),
        Format::TaskId => (
            is_task_id(s),
            Code::BadTaskId,
            "a task ID of letters, digits, '.', '_' and '-', at most 64 characters",
        ),
        Format::Time => (
            is_time(s),
            Code::BadTime,
            "an RFC 3339 time with an offset, such as 2026-11-28T14:05:00+01:00",
        ),
        Format::Hash => (
            is_hash(s),
            Code::BadHash,
            "a SHA-256 of 64 lowercase hex digits",
        ),
        Format::Path => (
            is_project_path(s) && !control_char(s) && s.len() <= MAX_TEXT_BYTES,
            Code::BadPath,
            "a relative path below the project root without '.' or '..' components",
        ),
        Format::Language => (
            is_language(s),
            Code::BadLanguage,
            "a language name of a-z, 0-9, _, +, # and -, at most 32 characters",
        ),
    };
    if !ok {
        cx.at(
            code,
            path,
            node,
            format!("\"{}\" is not {what}", shorten(s)),
        );
    }
    Some(s.clone())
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

fn int(cx: &mut Cx, node: &Node, path: &str, min: i64, max: i64) -> Option<i64> {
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

fn to_u32(n: i64) -> u32 {
    u32::try_from(n.max(0)).unwrap_or(u32::MAX)
}

/// A list with `min..=max` entries (reported, then read anyway).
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

/// A list of formatted strings without duplicates.
fn id_list(
    cx: &mut Cx,
    node: &Node,
    path: &str,
    max: usize,
    f: Format,
    what: &str,
) -> Option<Vec<String>> {
    let items = list(cx, node, path, 0, max, what)?;
    let mut out = Vec::new();
    let mut seen = HashSet::new();
    for (i, item) in items.iter().enumerate() {
        let p = index(path, i);
        if let Some(s) = formatted(cx, item, &p, f) {
            if !seen.insert(s.clone()) {
                cx.at(
                    Code::Duplicate,
                    &p,
                    item,
                    format!("\"{}\" is listed twice", shorten(&s)),
                );
            }
            out.push(s);
        }
    }
    Some(out)
}

/// Reports the second and later entry of each ID in `ids` (path, node, id).
fn duplicate_ids(cx: &mut Cx, ids: &[(String, &Node, String)], what: &str) {
    let mut seen = HashSet::new();
    for (path, node, id) in ids {
        if !seen.insert(id.as_str()) {
            cx.at(
                Code::DuplicateId,
                path,
                node,
                format!("two {what} have the ID \"{id}\""),
            );
        }
    }
}

/// Parses `bytes`; a parser error becomes the only problem.
/// Parses a protocol file's bytes with the safe parser ([`yaml::parse_node`]), its failure as the problem the
/// validator reports (the `kodare-decision` CLI reads drafts with it before adding their missing fields). A file that
/// does not parse because Git left conflict markers in it is reported as [`Code::MergeConflict`] at the first marker
/// (WB-23): the markers never parse as YAML at the start of a line, so a valid file is never taken for one.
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

/// The 1-based line of the first Git conflict marker in `bytes`, when it has a `<<<<<<<` line and a `>>>>>>>` line
/// (with `=======` or diff3's `|||||||` between them or not).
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

/// The decision ID in `name` when it names a file of `want`; else a `bad_file_name` problem.
fn name_id(
    cx: &mut Cx,
    name: &str,
    want: fn(&FileKind) -> bool,
    what: &str,
) -> Option<(String, FileKind)> {
    match FileName::parse(name) {
        FileName::Protocol { id, kind } if want(&kind) => Some((id, kind)),
        _ => {
            cx.push(
                Code::BadFileName,
                "",
                None,
                format!("\"{}\" is not the name of {what}", shorten(name)),
            );
            None
        }
    }
}

// ---- Decision (§4) --------------------------------------------------------------------------------------------------

/// Validates the decision file `name` (its bare file name, `DEC-NNNNNN.decision.yaml`) with content `bytes` (§4.6).
pub fn validate_decision(name: &str, bytes: &[u8]) -> Result<Decision, Vec<Problem>> {
    let root = parse(bytes)?;
    let mut cx = Cx::default();
    let stem = name_id(
        &mut cx,
        name,
        |k| *k == FileKind::Decision,
        "a decision file (DEC-NNNNNN.decision.yaml)",
    )
    .map(|(id, _)| id);
    let decision = decision(&mut cx, &root, stem.as_deref());
    cx.finish(decision)
}

const DECISION_FIELDS: &[&str] = &[
    "schema_version",
    "id",
    "created_at",
    "title",
    "category",
    "priority",
    "blocking",
    "context",
    "questions",
    "recommendation",
    "supersedes",
    "related",
    "requires_human",
];

fn decision(cx: &mut Cx, root: &Node, stem: Option<&str>) -> Option<Decision> {
    let (o, schema_version) = Obj::file(cx, root, DECISION_FIELDS).ok()?;
    let id = o.req_fmt(cx, "id", Format::DecisionId);
    if let (Some(id), Some(stem), Some(node)) = (&id, stem, o.get("id")) {
        if id != stem && is_decision_id(id) {
            cx.at(
                Code::IdMismatch,
                "id",
                node,
                format!("the id {id} differs from the file name's {stem}"),
            );
        }
    }
    let created_at = o.req_fmt(cx, "created_at", Format::Time);
    let title = o.req_text(cx, "title", TITLE);
    let category = o.req_enum(cx, "category", &Category::ALL);
    let priority = o.req_enum(
        cx,
        "priority",
        &[
            ("blocking", Priority::Blocking),
            ("normal", Priority::Normal),
        ],
    );
    let blocking = o
        .req(cx, "blocking")
        .and_then(|n| id_list(cx, n, "blocking", MAX_LIST, Format::TaskId, "tasks"));
    if let (Some(priority), Some(blocking)) = (priority, &blocking) {
        let node = o.get("priority").unwrap_or(root);
        match priority {
            Priority::Blocking if blocking.is_empty() => cx.at(
                Code::PriorityMismatch,
                "priority",
                node,
                "priority: blocking needs the waiting tasks in blocking",
            ),
            Priority::Normal if !blocking.is_empty() => cx.at(
                Code::PriorityMismatch,
                "priority",
                node,
                "priority: normal blocks no task; use blocking: [] or priority: blocking",
            ),
            _ => {}
        }
    }
    let context = o.req(cx, "context").and_then(|n| context(cx, n));
    let questions = o.req(cx, "questions").and_then(|n| questions(cx, n));
    let recommendation = match (o.get("recommendation"), &questions) {
        (None, _) => Some(Vec::new()),
        (Some(n), qs) => recommendations(cx, n, qs.as_deref()),
    };
    let refs = |cx: &mut Cx, key: &str| -> Option<Vec<String>> {
        let Some(node) = o.get(key) else {
            return Some(Vec::new());
        };
        let ids = id_list(cx, node, key, MAX_LIST, Format::DecisionId, "decisions")?;
        if let (Some(own), Value::Seq(items)) = (&id, &node.value) {
            for (i, (other, item)) in ids.iter().zip(items).enumerate() {
                if other == own {
                    cx.at(
                        Code::SelfReference,
                        &index(key, i),
                        item,
                        format!("{key} names the decision itself"),
                    );
                }
            }
        }
        Some(ids)
    };
    let supersedes = refs(cx, "supersedes");
    let related = refs(cx, "related");
    let requires_human = o.opt_bool(cx, "requires_human");
    Some(Decision {
        schema_version: schema_version?,
        id: id?,
        created_at: created_at?,
        title: title?,
        category: category?,
        priority: priority?,
        blocking: blocking?,
        context: context?,
        questions: questions?,
        recommendation: recommendation?,
        supersedes: supersedes?,
        related: related?,
        requires_human: requires_human.unwrap_or(false),
    })
}

fn context(cx: &mut Cx, node: &Node) -> Option<Context> {
    let o = Obj::new(
        cx,
        node,
        "context",
        &[
            "description",
            "why_human_input",
            "impact",
            "task_id",
            "alternatives",
            "files",
        ],
    )?;
    let description = o.req_text(cx, "description", TEXT);
    let why_human_input = o.req_text(cx, "why_human_input", TEXT);
    let impact = o.req_text(cx, "impact", TEXT);
    let task_id = o.opt_fmt(cx, "task_id", Format::TaskId);
    let alternatives = o.opt_text(cx, "alternatives", TEXT);
    let files = match o.get("files") {
        None => Some(Vec::new()),
        Some(n) => list(cx, n, "context.files", 0, MAX_LIST, "files").map(|items| {
            items
                .iter()
                .enumerate()
                .filter_map(|(i, item)| file_link(cx, item, &index("context.files", i)))
                .collect()
        }),
    };
    Some(Context {
        description: description?,
        why_human_input: why_human_input?,
        impact: impact?,
        task_id,
        alternatives,
        files: files?,
    })
}

fn file_link(cx: &mut Cx, node: &Node, path: &str) -> Option<FileLink> {
    let o = Obj::new(cx, node, path, &["path", "line", "note"])?;
    let p = o.req_fmt(cx, "path", Format::Path);
    let line = o.opt_int(cx, "line", 1, i64::from(u32::MAX)).map(to_u32);
    let note = o.opt_text(cx, "note", SHORT);
    Some(FileLink {
        path: p?,
        line,
        note,
    })
}

fn questions(cx: &mut Cx, node: &Node) -> Option<Vec<Question>> {
    let items = list(cx, node, "questions", 1, MAX_QUESTIONS, "questions")?;
    let mut ids = Vec::new();
    let mut out = Vec::new();
    let mut complete = true;
    for (i, item) in items.iter().enumerate() {
        let path = index("questions", i);
        if let Some(
            n @ Node {
                value: Value::Str(id),
                ..
            },
        ) = field(item, "id")
        {
            ids.push((join(&path, "id"), n, id.clone()));
        }
        match question(cx, item, &path) {
            Some(q) => out.push(q),
            None => complete = false,
        }
    }
    duplicate_ids(cx, &ids, "questions");
    complete.then_some(out)
}

const QUESTION_FIELDS: &[&str] = &[
    "id",
    "header",
    "prompt",
    "type",
    "required",
    "options",
    "allow_other",
    "min_select",
    "max_select",
    "multiline",
    "max_length",
    "placeholder",
];

#[derive(Clone, Copy, PartialEq, Eq)]
enum QType {
    Single,
    Multiple,
    YesNo,
    Text,
}

fn question(cx: &mut Cx, node: &Node, path: &str) -> Option<Question> {
    let o = Obj::new(cx, node, path, QUESTION_FIELDS)?;
    let id = o.req_fmt(cx, "id", Format::Identifier);
    let header = o.req_text(cx, "header", HEADER);
    let prompt = o.req_text(cx, "prompt", SHORT);
    let required = o.opt_bool(cx, "required").unwrap_or(true);
    let qtype = o.req_enum(
        cx,
        "type",
        &[
            ("single", QType::Single),
            ("multiple", QType::Multiple),
            ("yes_no", QType::YesNo),
            ("text", QType::Text),
        ],
    );
    let kind = match qtype? {
        QType::Text => {
            for key in ["options", "allow_other", "min_select", "max_select"] {
                o.not_allowed(cx, key, "on a text question");
            }
            let multiline = o.opt_bool(cx, "multiline").unwrap_or(false);
            let max_length = o
                .opt_int(cx, "max_length", 1, i64::from(MAX_TEXT_LENGTH))
                .map_or(MAX_TEXT_LENGTH, to_u32);
            let placeholder = o.opt_text(cx, "placeholder", SHORT);
            QuestionKind::Text {
                multiline,
                max_length,
                placeholder,
            }
        }
        t => {
            for key in ["multiline", "max_length", "placeholder"] {
                o.not_allowed(cx, key, "on a choice question");
            }
            if t != QType::Multiple {
                for key in ["min_select", "max_select"] {
                    o.not_allowed(cx, key, "on a single or yes_no question");
                }
            }
            let allow_other = o.opt_bool(cx, "allow_other").unwrap_or(t != QType::YesNo);
            let options = if t == QType::YesNo {
                yes_no_options(cx, &o)?
            } else {
                let n = o.req(cx, "options")?;
                let items = list(cx, n, &o.path("options"), 2, MAX_OPTIONS, "options")?;
                options(cx, items, &o.path("options"))?
            };
            match t {
                QType::Single => QuestionKind::Single {
                    options,
                    allow_other,
                },
                QType::YesNo => QuestionKind::YesNo {
                    options,
                    allow_other,
                },
                _ => {
                    let count = options.len() as i64;
                    let min = o.opt_int(cx, "min_select", 0, i64::MAX);
                    let max = o.opt_int(cx, "max_select", 1, i64::MAX);
                    let (min_v, max_v) = (min.unwrap_or(1), max.unwrap_or(count));
                    if max_v > count {
                        let node = o.get("max_select").unwrap_or(node);
                        cx.at(
                            Code::SelectRange,
                            &o.path("max_select"),
                            node,
                            format!("max_select {max_v} is more than the {count} options"),
                        );
                    }
                    if min_v > max_v {
                        let node = o.get("min_select").unwrap_or(node);
                        cx.at(
                            Code::SelectRange,
                            &o.path("min_select"),
                            node,
                            format!("min_select {min_v} is more than max_select {max_v}"),
                        );
                    }
                    QuestionKind::Multiple {
                        options,
                        allow_other,
                        min_select: to_u32(min_v),
                        max_select: to_u32(max_v),
                    }
                }
            }
        }
    };
    Some(Question {
        id: id?,
        header: header?,
        prompt: prompt?,
        required,
        kind,
    })
}

fn yes_no_options(cx: &mut Cx, o: &Obj<'_>) -> Option<Vec<QuestionOption>> {
    let path = o.path("options");
    let Some(n) = o.get("options") else {
        return Some(
            [("yes", "Yes"), ("no", "No")]
                .into_iter()
                .map(|(id, label)| QuestionOption {
                    id: id.into(),
                    label: label.into(),
                    description: None,
                    preview: None,
                })
                .collect(),
        );
    };
    let items = list(cx, n, &path, 0, usize::MAX, "options")?;
    let options = options(cx, items, &path)?;
    let ids: Vec<&str> = options.iter().map(|o| o.id.as_str()).collect();
    if ids != ["yes", "no"] {
        cx.at(
            Code::YesNoOptions,
            &path,
            n,
            "a yes_no question's options are exactly \"yes\" and \"no\", in that order",
        );
    }
    Some(options)
}

fn options(cx: &mut Cx, items: &[Node], path: &str) -> Option<Vec<QuestionOption>> {
    let mut ids = Vec::new();
    let mut out = Vec::new();
    let mut complete = true;
    for (i, item) in items.iter().enumerate() {
        let p = index(path, i);
        if let Some(
            n @ Node {
                value: Value::Str(id),
                ..
            },
        ) = field(item, "id")
        {
            ids.push((join(&p, "id"), n, id.clone()));
        }
        match option(cx, item, &p) {
            Some(o) => out.push(o),
            None => complete = false,
        }
    }
    duplicate_ids(cx, &ids, "options");
    complete.then_some(out)
}

fn option(cx: &mut Cx, node: &Node, path: &str) -> Option<QuestionOption> {
    let o = Obj::new(cx, node, path, &["id", "label", "description", "preview"])?;
    let id = o.req_fmt(cx, "id", Format::Identifier);
    let label = o.req_text(cx, "label", SHORT);
    let description = o.opt_text(cx, "description", TEXT);
    let preview = match o.get("preview") {
        None => None,
        Some(n) => Some(preview(cx, n, &o.path("preview"))?),
    };
    Some(QuestionOption {
        id: id?,
        label: label?,
        description,
        preview,
    })
}

fn preview(cx: &mut Cx, node: &Node, path: &str) -> Option<Preview> {
    let o = Obj::new(cx, node, path, &["kind", "language", "content"])?;
    let kind = o.req_enum(
        cx,
        "kind",
        &[
            ("markdown", PreviewKind::Markdown),
            ("code", PreviewKind::Code),
        ],
    );
    if kind == Some(PreviewKind::Markdown) {
        o.not_allowed(cx, "language", "on a markdown preview");
    }
    let language = o.opt_fmt(cx, "language", Format::Language);
    let content = o.req_text(cx, "content", PREVIEW);
    Some(Preview {
        kind: kind?,
        language: language.filter(|_| kind == Some(PreviewKind::Code)),
        content: content?,
    })
}

fn recommendations(
    cx: &mut Cx,
    node: &Node,
    questions: Option<&[Question]>,
) -> Option<Vec<Recommendation>> {
    let items = list(
        cx,
        node,
        "recommendation",
        0,
        MAX_QUESTIONS,
        "recommendations",
    )?;
    let mut ids = Vec::new();
    let mut out = Vec::new();
    for (i, item) in items.iter().enumerate() {
        let path = index("recommendation", i);
        let Some(r) = recommendation(cx, item, &path) else {
            continue;
        };
        let qnode = field(item, "question_id").unwrap_or(item);
        ids.push((join(&path, "question_id"), qnode, r.question_id.clone()));
        if let Some(qs) = questions {
            check_recommendation(cx, &r, item, &path, qs);
        }
        out.push(r);
    }
    duplicate_ids(cx, &ids, "recommendations");
    (out.len() == items.len()).then_some(out)
}

fn field<'a>(node: &'a Node, key: &str) -> Option<&'a Node> {
    match &node.value {
        Value::Map(entries) => entries.iter().find(|e| e.key == key).map(|e| &e.value),
        _ => None,
    }
}

fn recommendation(cx: &mut Cx, node: &Node, path: &str) -> Option<Recommendation> {
    let o = Obj::new(
        cx,
        node,
        path,
        &["question_id", "option_ids", "text", "rationale"],
    )?;
    let question_id = o.req_fmt(cx, "question_id", Format::Identifier);
    let option_ids = match o.get("option_ids") {
        None => None,
        Some(n) => Some(id_list(
            cx,
            n,
            &o.path("option_ids"),
            MAX_OPTIONS,
            Format::Identifier,
            "options",
        )?),
    };
    let text = o.opt_text(cx, "text", ANSWER_TEXT);
    match (o.has("option_ids"), o.has("text")) {
        (true, true) => o.not_allowed(cx, "text", "together with option_ids"),
        (false, false) => o.missing(cx, "option_ids", " (or text, for a text question)"),
        _ => {}
    }
    let rationale = o.req_text(cx, "rationale", TEXT);
    Some(Recommendation {
        question_id: question_id?,
        option_ids,
        text,
        rationale: rationale?,
    })
}

fn check_recommendation(cx: &mut Cx, r: &Recommendation, node: &Node, path: &str, qs: &[Question]) {
    let qid_node = field(node, "question_id").unwrap_or(node);
    let Some(q) = qs.iter().find(|q| q.id == r.question_id) else {
        cx.at(
            Code::UnknownQuestion,
            &join(path, "question_id"),
            qid_node,
            format!("the decision has no question \"{}\"", r.question_id),
        );
        return;
    };
    let shape = |cx: &mut Cx, key: &str, msg: String| {
        let n = field(node, key).unwrap_or(node);
        cx.at(Code::RecommendationShape, &join(path, key), n, msg);
    };
    match &q.kind {
        QuestionKind::Text {
            max_length,
            multiline,
            ..
        } => {
            if r.option_ids.is_some() {
                shape(
                    cx,
                    "option_ids",
                    format!("\"{}\" is a text question: recommend a text", q.id),
                );
            }
            if let Some(t) = &r.text {
                check_text_answer(
                    cx,
                    t,
                    *max_length,
                    *multiline,
                    field(node, "text"),
                    &join(path, "text"),
                );
            }
        }
        kind => {
            if r.text.is_some() {
                shape(
                    cx,
                    "text",
                    format!("\"{}\" is a choice question: recommend option_ids", q.id),
                );
            }
            let Some(ids) = &r.option_ids else { return };
            unknown_options(
                cx,
                ids,
                kind,
                field(node, "option_ids"),
                &join(path, "option_ids"),
                &q.id,
            );
            let n = ids.len() as u32;
            match kind {
                QuestionKind::Multiple {
                    min_select,
                    max_select,
                    ..
                } if n < *min_select || n > *max_select => shape(
                    cx,
                    "option_ids",
                    format!(
                        "recommend {min_select}..{max_select} options for \"{}\"",
                        q.id
                    ),
                ),
                QuestionKind::Single { .. } | QuestionKind::YesNo { .. } if n != 1 => shape(
                    cx,
                    "option_ids",
                    format!("recommend exactly one option for \"{}\"", q.id),
                ),
                _ => {}
            }
        }
    }
}

fn unknown_options(
    cx: &mut Cx,
    ids: &[String],
    kind: &QuestionKind,
    node: Option<&Node>,
    path: &str,
    qid: &str,
) {
    for (i, id) in ids.iter().enumerate() {
        if !kind.options().iter().any(|o| &o.id == id) {
            let item = match node.map(|n| &n.value) {
                Some(Value::Seq(items)) => items.get(i),
                _ => None,
            };
            let pos = item.or(node).map(|n| n.pos);
            cx.push(
                Code::UnknownOption,
                &index(path, i),
                pos,
                format!("the question \"{qid}\" has no option \"{id}\""),
            );
        }
    }
}

fn check_text_answer(
    cx: &mut Cx,
    t: &str,
    max_length: u32,
    multiline: bool,
    node: Option<&Node>,
    path: &str,
) {
    let pos = node.map(|n| n.pos);
    if t.chars().count() > max_length as usize {
        cx.push(
            Code::OverMaxLength,
            path,
            pos,
            format!("the text is longer than the question's max_length {max_length}"),
        );
    }
    if !multiline && t.trim_end_matches('\n').contains('\n') {
        cx.push(
            Code::NotMultiline,
            path,
            pos,
            "the question takes one line; the text has line breaks",
        );
    }
}

// ---- Answers (§5) ---------------------------------------------------------------------------------------------------

const ANSWER_FIELDS: &[&str] = &[
    "schema_version",
    "decision_id",
    "decision_sha256",
    "answered_at",
    "answer_version",
    "replaces_sha256",
    "answered_by",
    "proposal_sha256",
    "countdown_seconds",
    "answers",
    "note",
];

/// Validates the answer file `name` (`DEC-NNNNNN.answer.yaml` or `.answer.<n>.yaml`) with content `bytes` against
/// `decision` and the SHA-256 of the decision file's bytes (§5.1–§5.3). Whether the version is in the chain is
/// [`answer_chain`]'s; whether a `claude_auto` answer matches its proposal is [`check_auto_answer`]'s.
pub fn validate_answer(
    name: &str,
    bytes: &[u8],
    decision: &Decision,
    decision_sha256: &str,
) -> Result<Answer, Vec<Problem>> {
    let root = parse(bytes)?;
    let mut cx = Cx::default();
    let named = name_id(
        &mut cx,
        name,
        |k| matches!(k, FileKind::Answer(_)),
        "an answer file (DEC-NNNNNN.answer.yaml or DEC-NNNNNN.answer.<n>.yaml)",
    );
    let answer = answer(&mut cx, &root, named, decision, decision_sha256);
    cx.finish(answer)
}

fn answer(
    cx: &mut Cx,
    root: &Node,
    named: Option<(String, FileKind)>,
    decision: &Decision,
    decision_sha256: &str,
) -> Option<Answer> {
    let (o, schema_version) = Obj::file(cx, root, ANSWER_FIELDS).ok()?;
    let (decision_id, sha) = header(
        cx,
        &o,
        named.as_ref().map(|(id, _)| id.as_str()),
        decision,
        decision_sha256,
    );
    let answered_at = o.req_fmt(cx, "answered_at", Format::Time);
    let version = o.req_int(cx, "answer_version", 1, MAX_ANSWER_VERSION);
    if let (Some(v), Some((_, FileKind::Answer(n))), Some(node)) =
        (version, &named, o.get("answer_version"))
    {
        if v != i64::from(*n) && (1..=MAX_ANSWER_VERSION).contains(&v) {
            cx.at(
                Code::VersionMismatch,
                "answer_version",
                node,
                format!("answer_version {v} differs from the file name's version {n}"),
            );
        }
    }
    let replaces_sha256 = o.opt_fmt(cx, "replaces_sha256", Format::Hash);
    match version {
        Some(1) => o.not_allowed(cx, "replaces_sha256", "in version 1"),
        Some(v) if v >= 2 && !o.has("replaces_sha256") => o.missing(
            cx,
            "replaces_sha256",
            " (versions 2 and later name the version they replace)",
        ),
        _ => {}
    }
    let answered_by = o.req_enum(
        cx,
        "answered_by",
        &[
            ("user", AnsweredBy::User),
            ("claude_auto", AnsweredBy::ClaudeAuto),
        ],
    );
    let proposal_sha256 = o.opt_fmt(cx, "proposal_sha256", Format::Hash);
    let (lo, hi) = COUNTDOWN_SECONDS;
    let countdown_seconds = o.opt_int(cx, "countdown_seconds", lo, hi).map(to_u32);
    match answered_by {
        Some(AnsweredBy::ClaudeAuto) => {
            if !o.has("proposal_sha256") {
                o.missing(
                    cx,
                    "proposal_sha256",
                    " (an automatic answer names its proposal)",
                );
            }
            if !o.has("countdown_seconds") {
                o.missing(
                    cx,
                    "countdown_seconds",
                    " (an automatic answer records its countdown)",
                );
            }
            if let (Some(v), Some(node)) = (version, o.get("answer_version")) {
                if v != 1 {
                    cx.at(
                        Code::AutoAnswerVersion,
                        "answer_version",
                        node,
                        "an automatic answer (claude_auto) is always version 1",
                    );
                }
            }
        }
        Some(AnsweredBy::User) => {
            o.not_allowed(cx, "countdown_seconds", "on an answer given by the user")
        }
        None => {}
    }
    let answers = o
        .req(cx, "answers")
        .and_then(|n| answer_entries(cx, n, decision));
    let note = o.opt_text(cx, "note", TEXT);
    Some(Answer {
        schema_version: schema_version?,
        decision_id: decision_id?,
        decision_sha256: sha?,
        answered_at: answered_at?,
        answer_version: to_u32(version?),
        replaces_sha256,
        answered_by: answered_by?,
        proposal_sha256,
        countdown_seconds,
        answers: answers?,
        note,
    })
}

/// `decision_id` and `decision_sha256` of an answer, a proposal or a closure, checked against the file name, the
/// decision's ID and its file's hash.
fn header(
    cx: &mut Cx,
    o: &Obj<'_>,
    name_id: Option<&str>,
    decision: &Decision,
    decision_sha256: &str,
) -> (Option<String>, Option<String>) {
    let id = o.req_fmt(cx, "decision_id", Format::DecisionId);
    if let (Some(id), Some(node)) = (&id, o.get("decision_id")) {
        let other = [name_id, Some(decision.id.as_str())]
            .into_iter()
            .flatten()
            .find(|other| other != id);
        if let Some(other) = other.filter(|_| is_decision_id(id)) {
            cx.at(
                Code::IdMismatch,
                "decision_id",
                node,
                format!("decision_id {id} differs from the decision {other}"),
            );
        }
    }
    let sha = o.req_fmt(cx, "decision_sha256", Format::Hash);
    if let (Some(sha), Some(node)) = (&sha, o.get("decision_sha256")) {
        if sha != decision_sha256 && is_hash(sha) {
            cx.at(
                Code::DecisionMismatch,
                "decision_sha256",
                node,
                "the decision file has changed since this was written (its SHA-256 differs)",
            );
        }
    }
    (id, sha)
}

/// The `answers` list of an answer or a proposal, against the decision (§5.2, §5.3).
fn answer_entries(cx: &mut Cx, node: &Node, decision: &Decision) -> Option<Vec<QuestionAnswer>> {
    let items = list(cx, node, "answers", 0, MAX_QUESTIONS, "answers")?;
    let mut out = Vec::new();
    let mut nodes = Vec::new();
    for (i, item) in items.iter().enumerate() {
        if let Some(a) = answer_entry(cx, item, &index("answers", i)) {
            out.push(a);
            nodes.push(item);
        }
    }
    if out.len() != items.len() {
        return None;
    }
    cx.problems.extend(check_entries(
        decision,
        &out,
        |i| Some(nodes[i]),
        Some(node.pos),
    ));
    Some(out)
}

fn answer_entry(cx: &mut Cx, node: &Node, path: &str) -> Option<QuestionAnswer> {
    let o = Obj::new(
        cx,
        node,
        path,
        &["question_id", "option_ids", "other_text", "text", "comment"],
    )?;
    let question_id = o.req_fmt(cx, "question_id", Format::Identifier);
    let option_ids = match o.get("option_ids") {
        None => None,
        Some(n) => Some(id_list(
            cx,
            n,
            &o.path("option_ids"),
            MAX_OPTIONS,
            Format::Identifier,
            "options",
        )?),
    };
    let other_text = o.opt_text(cx, "other_text", TEXT);
    let text = o.opt_text(cx, "text", ANSWER_TEXT);
    let comment = o.opt_text(cx, "comment", TEXT);
    if !["option_ids", "other_text", "text", "comment"]
        .iter()
        .any(|k| o.has(k))
    {
        cx.at(
            Code::EmptyEntry,
            path,
            node,
            "an answer entry needs option_ids, other_text, text or comment",
        );
    }
    Some(QuestionAnswer {
        question_id: question_id?,
        option_ids,
        other_text,
        text,
        comment,
    })
}

/// The rules of §5.2 / §5.3 between `answers` and `decision`: unknown or repeated questions, unknown options, fields
/// that do not belong to the question's type, `other_text` without `allow_other`, texts over `max_length` or with
/// line breaks on a one-line question, and every required question answered. Paths are `answers[i]…`; `node_of`
/// gives an entry's node for positions, `list_pos` the list's.
fn check_entries<'a>(
    decision: &Decision,
    answers: &[QuestionAnswer],
    node_of: impl Fn(usize) -> Option<&'a Node>,
    list_pos: Option<Pos>,
) -> Vec<Problem> {
    let mut cx = Cx::default();
    let mut seen = HashSet::new();
    for (i, a) in answers.iter().enumerate() {
        let path = index("answers", i);
        let node = node_of(i);
        let pos = node.map(|n| n.pos);
        let at = |key: &str| node.and_then(|n| field(n, key)).or(node);
        let Some(q) = decision.question(&a.question_id) else {
            cx.push(
                Code::UnknownQuestion,
                &join(&path, "question_id"),
                at("question_id").map(|n| n.pos),
                format!("the decision has no question \"{}\"", a.question_id),
            );
            continue;
        };
        if !seen.insert(q.id.as_str()) {
            cx.push(
                Code::DuplicateId,
                &join(&path, "question_id"),
                at("question_id").map(|n| n.pos),
                format!("the question \"{}\" is answered twice", q.id),
            );
            continue;
        }
        let shape = |cx: &mut Cx, key: &str, msg: String| {
            cx.push(
                Code::AnswerShape,
                &join(&path, key),
                at(key).map(|n| n.pos),
                msg,
            );
        };
        let answered = match &q.kind {
            QuestionKind::Text {
                max_length,
                multiline,
                ..
            } => {
                for (key, present) in [
                    ("option_ids", a.option_ids.is_some()),
                    ("other_text", a.other_text.is_some()),
                ] {
                    if present {
                        shape(
                            &mut cx,
                            key,
                            format!("\"{}\" is a text question: answer with text", q.id),
                        );
                    }
                }
                if let Some(t) = &a.text {
                    check_text_answer(
                        &mut cx,
                        t,
                        *max_length,
                        *multiline,
                        at("text"),
                        &join(&path, "text"),
                    );
                }
                a.text.is_some()
            }
            kind => {
                if a.text.is_some() {
                    shape(
                        &mut cx,
                        "text",
                        format!(
                            "\"{}\" is a choice question: answer with option_ids or other_text",
                            q.id
                        ),
                    );
                }
                if a.other_text.is_some() && !kind.allow_other() {
                    cx.push(
                        Code::OtherNotAllowed,
                        &join(&path, "other_text"),
                        at("other_text").map(|n| n.pos),
                        format!(
                            "the question \"{}\" does not allow an answer of your own",
                            q.id
                        ),
                    );
                }
                let ids = a.option_ids.as_deref().unwrap_or(&[]);
                unknown_options(
                    &mut cx,
                    ids,
                    kind,
                    at("option_ids"),
                    &join(&path, "option_ids"),
                    &q.id,
                );
                let n = ids.len() as u32;
                let other = a.other_text.is_some();
                match kind {
                    QuestionKind::Multiple {
                        min_select,
                        max_select,
                        ..
                    } => {
                        if n > *max_select {
                            shape(
                                &mut cx,
                                "option_ids",
                                format!(
                                    "at most {max_select} options may be chosen for \"{}\"",
                                    q.id
                                ),
                            );
                        }
                        (other || n >= *min_select)
                            && n <= *max_select
                            && (other || a.option_ids.is_some())
                    }
                    _ => {
                        if n > 1 {
                            shape(
                                &mut cx,
                                "option_ids",
                                format!("choose one option for \"{}\"", q.id),
                            );
                        } else if n == 1 && other {
                            shape(
                                &mut cx,
                                "other_text",
                                format!(
                                    "\"{}\" takes one option or an answer of your own, not both",
                                    q.id
                                ),
                            );
                        }
                        n <= 1 && (n == 1) != other
                    }
                }
            }
        };
        let only_comment = a.option_ids.is_none() && a.other_text.is_none() && a.text.is_none();
        if !answered && !only_comment {
            cx.push(
                Code::NotAnswered,
                &path,
                pos,
                format!("the entry does not answer \"{}\"", q.id),
            );
        } else if !answered && q.required {
            cx.push(
                Code::NotAnswered,
                &path,
                pos,
                format!(
                    "\"{}\" is required; a comment alone does not answer it",
                    q.id
                ),
            );
        }
    }
    for q in &decision.questions {
        if q.required && !answers.iter().any(|a| a.question_id == q.id) {
            cx.push(
                Code::NotAnswered,
                "answers",
                list_pos,
                format!("the required question \"{}\" is not answered", q.id),
            );
        }
    }
    cx.problems
}

/// The rules of §5.2 / §5.3 between `answers` (already valid on their own, e.g. built by the UI) and `decision`;
/// empty when they make a valid answer. No positions (there is no file yet).
pub fn check_answers(decision: &Decision, answers: &[QuestionAnswer]) -> Vec<Problem> {
    check_entries(decision, answers, |_| None, None)
}

/// An answer with `answered_by: claude_auto` against the proposal it accepts (§7.3): the proposal must exist, its
/// file's hash be `proposal_sha256`, and the answers be the proposal's unchanged. `proposal` is the decision's valid
/// proposal with its file's SHA-256. Empty for a user's answer.
pub fn check_auto_answer(answer: &Answer, proposal: Option<(&Proposal, &str)>) -> Vec<Problem> {
    if answer.answered_by != AnsweredBy::ClaudeAuto {
        return Vec::new();
    }
    let problem = |path: &str, message: &str| Problem {
        code: Code::ProposalMismatch,
        path: path.into(),
        message: message.into(),
        line: None,
        column: None,
    };
    match proposal {
        None => vec![problem(
            "proposal_sha256",
            "an automatic answer without a valid proposal file",
        )],
        Some((_, sha)) if answer.proposal_sha256.as_deref() != Some(sha) => vec![problem(
            "proposal_sha256",
            "proposal_sha256 is not the hash of the proposal file",
        )],
        Some((p, _)) if p.answers != answer.answers => vec![problem(
            "answers",
            "an automatic answer must carry the proposal's answers unchanged",
        )],
        Some(_) => Vec::new(),
    }
}

// ---- Proposal (§7.2) and closure (§6) -------------------------------------------------------------------------------

/// Validates the proposal file `name` (`DEC-NNNNNN.proposed.yaml`) against `decision` and its file's hash: its
/// `answers` must make a valid version 1 answer (§7.2). Whether the decision is eligible is not a property of the
/// file (§7.1, T-M6-05).
pub fn validate_proposal(
    name: &str,
    bytes: &[u8],
    decision: &Decision,
    decision_sha256: &str,
) -> Result<Proposal, Vec<Problem>> {
    let root = parse(bytes)?;
    let mut cx = Cx::default();
    let named = name_id(
        &mut cx,
        name,
        |k| *k == FileKind::Proposed,
        "a proposal file (DEC-NNNNNN.proposed.yaml)",
    );
    let proposal = (|| {
        let (o, schema_version) = Obj::file(
            &mut cx,
            &root,
            &[
                "schema_version",
                "decision_id",
                "decision_sha256",
                "proposed_at",
                "answers",
                "rationale",
            ],
        )
        .ok()?;
        let (decision_id, sha) = header(
            &mut cx,
            &o,
            named.as_ref().map(|(id, _)| id.as_str()),
            decision,
            decision_sha256,
        );
        let proposed_at = o.req_fmt(&mut cx, "proposed_at", Format::Time);
        let answers = o
            .req(&mut cx, "answers")
            .and_then(|n| answer_entries(&mut cx, n, decision));
        let rationale = o.opt_text(&mut cx, "rationale", TEXT);
        Some(Proposal {
            schema_version: schema_version?,
            decision_id: decision_id?,
            decision_sha256: sha?,
            proposed_at: proposed_at?,
            answers: answers?,
            rationale,
        })
    })();
    cx.finish(proposal)
}

/// Validates the closure file `name` (`DEC-NNNNNN.closed.yaml`) against the decision and its file's hash (§6). A
/// closure without a decision is an orphan (T-M6-02), not validated here. `superseded_by` naming a decision that
/// does not exist is a warning of the folder, not a problem of the file.
pub fn validate_closure(
    name: &str,
    bytes: &[u8],
    decision: &Decision,
    decision_sha256: &str,
) -> Result<Closure, Vec<Problem>> {
    let root = parse(bytes)?;
    let mut cx = Cx::default();
    let named = name_id(
        &mut cx,
        name,
        |k| *k == FileKind::Closed,
        "a closure file (DEC-NNNNNN.closed.yaml)",
    );
    let closure = (|| {
        let (o, schema_version) = Obj::file(
            &mut cx,
            &root,
            &[
                "schema_version",
                "decision_id",
                "decision_sha256",
                "closed_at",
                "status",
                "superseded_by",
                "reason",
            ],
        )
        .ok()?;
        let (decision_id, sha) = header(
            &mut cx,
            &o,
            named.as_ref().map(|(id, _)| id.as_str()),
            decision,
            decision_sha256,
        );
        let closed_at = o.req_fmt(&mut cx, "closed_at", Format::Time);
        let status = o.req_enum(
            &mut cx,
            "status",
            &[
                ("withdrawn", ClosureStatus::Withdrawn),
                ("superseded", ClosureStatus::Superseded),
            ],
        );
        let superseded_by = o.opt_fmt(&mut cx, "superseded_by", Format::DecisionId);
        match status {
            Some(ClosureStatus::Superseded) if !o.has("superseded_by") => o.missing(
                &mut cx,
                "superseded_by",
                " (a superseded decision names the decision that replaces it)",
            ),
            Some(ClosureStatus::Withdrawn) => {
                o.not_allowed(&mut cx, "superseded_by", "on a withdrawal")
            }
            _ => {}
        }
        if let (Some(by), Some(id), Some(node)) =
            (&superseded_by, &decision_id, o.get("superseded_by"))
        {
            if by == id {
                cx.at(
                    Code::SelfReference,
                    "superseded_by",
                    node,
                    "a decision cannot be superseded by itself",
                );
            }
        }
        let reason = o.opt_text(&mut cx, "reason", TEXT);
        Some(Closure {
            schema_version: schema_version?,
            decision_id: decision_id?,
            decision_sha256: sha?,
            closed_at: closed_at?,
            status: status?,
            superseded_by,
            reason,
        })
    })();
    cx.finish(closure)
}

/// Validates the used mark `name` (`DEC-NNNNNN.used.yaml`) against the decision and its file's hash (§6a,
/// T-INV-50). Which answer version `answer_sha256` names — the active one or an earlier one — is derived with the
/// folder (`status`), not a property of the file.
pub fn validate_used(
    name: &str,
    bytes: &[u8],
    decision: &Decision,
    decision_sha256: &str,
) -> Result<UsedMark, Vec<Problem>> {
    let root = parse(bytes)?;
    let mut cx = Cx::default();
    let named = name_id(
        &mut cx,
        name,
        |k| *k == FileKind::Used,
        "a used mark (DEC-NNNNNN.used.yaml)",
    );
    let used = (|| {
        let (o, schema_version) = Obj::file(
            &mut cx,
            &root,
            &[
                "schema_version",
                "decision_id",
                "decision_sha256",
                "answer_sha256",
                "used_at",
                "note",
            ],
        )
        .ok()?;
        let (decision_id, sha) = header(
            &mut cx,
            &o,
            named.as_ref().map(|(id, _)| id.as_str()),
            decision,
            decision_sha256,
        );
        let answer_sha256 = o.req_fmt(&mut cx, "answer_sha256", Format::Hash);
        let used_at = o.req_fmt(&mut cx, "used_at", Format::Time);
        let note = o.opt_text(&mut cx, "note", TEXT);
        Some(UsedMark {
            schema_version: schema_version?,
            decision_id: decision_id?,
            decision_sha256: sha?,
            answer_sha256: answer_sha256?,
            used_at: used_at?,
            note,
        })
    })();
    cx.finish(used)
}

// ---- The answer chain (§5.4, D-158) ---------------------------------------------------------------------------------

/// One answer file of a decision, for [`answer_chain`].
#[derive(Debug, Clone, Copy)]
pub struct ChainEntry<'a> {
    /// The version in the file name.
    pub version: u32,
    /// The SHA-256 of the file's bytes.
    pub sha256: &'a str,
    /// The validated answer; `None` when the file is invalid on its own.
    pub answer: Option<&'a Answer>,
}

/// An answer version's place in the chain (§5.4).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case", tag = "state", content = "reason")]
pub enum VersionState {
    /// The highest version in the chain: the answer that counts.
    Active,
    /// In the chain, below the active version.
    Replaced,
    /// Not in the chain: invalid on its own (`None`), or `gap`, `chain_broken`, `replaces_mismatch`.
    Invalid(Option<Code>),
}

/// The state of each of a decision's answer files (same order as `entries`; versions are unique per decision by
/// their file names). Version 1 is in the chain when valid; version n ≥ 2 when valid, n − 1 is in the chain and its
/// `replaces_sha256` is n − 1's hash. The active version is the highest in the chain; none when version 1 is missing
/// or invalid (the decision is then `invalid` if any answer file exists, T-M6-02).
pub fn answer_chain(entries: &[ChainEntry<'_>]) -> Vec<VersionState> {
    let by_version = |v: u32| entries.iter().find(|e| e.version == v);
    let mut in_chain: Vec<u32> = Vec::new();
    let mut states = vec![VersionState::Invalid(None); entries.len()];
    let mut order: Vec<usize> = (0..entries.len()).collect();
    order.sort_by_key(|&i| entries[i].version);
    for i in order {
        let e = &entries[i];
        let Some(answer) = e.answer else {
            continue;
        };
        states[i] = if e.version == 1 {
            in_chain.push(1);
            VersionState::Active
        } else {
            match by_version(e.version - 1) {
                None => VersionState::Invalid(Some(Code::Gap)),
                Some(_) if !in_chain.contains(&(e.version - 1)) => {
                    VersionState::Invalid(Some(Code::ChainBroken))
                }
                Some(prev) if answer.replaces_sha256.as_deref() != Some(prev.sha256) => {
                    VersionState::Invalid(Some(Code::ReplacesMismatch))
                }
                Some(_) => {
                    in_chain.push(e.version);
                    VersionState::Active
                }
            }
        };
    }
    let active = in_chain.iter().max().copied();
    for (i, e) in entries.iter().enumerate() {
        if states[i] == VersionState::Active && Some(e.version) != active {
            states[i] = VersionState::Replaced;
        }
    }
    states
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn codes_are_listed_once_and_round_trip() {
        let mut seen = HashSet::new();
        for &c in ALL {
            assert!(seen.insert(c.as_str()), "{c}");
            assert_eq!(Code::parse(c.as_str()), Some(c));
            assert_eq!(serde_json::to_value(c).unwrap(), c.as_str());
        }
        for (c, why) in RUST_ONLY {
            assert!(ALL.contains(c) && !why.is_empty());
        }
    }

    #[test]
    fn times() {
        for ok in [
            "2026-11-28T14:05:00+01:00",
            "2026-11-28T14:05:00Z",
            "2026-11-28T23:59:60.123-05:30",
        ] {
            assert!(is_time(ok), "{ok}");
        }
        for bad in [
            "2026-11-28 14:05:00Z",
            "2026-11-28T14:05:00",
            "2026-13-28T14:05:00Z",
            "2026-11-00T14:05:00Z",
            "2026-11-28T24:00:00Z",
            "2026-11-28T14:05:00.Z",
            "2026-11-28T14:05:00+0100",
            "2026-11-28T14:05:00z",
            "2026-11-28T14:05:00+01:00x",
            "",
        ] {
            assert!(!is_time(bad), "{bad}");
        }
    }

    // WB-23: an answer given on two machines and merged by Git.
    #[test]
    fn merge_conflicts_are_named() {
        let merged =
            "schema_version: 1\n<<<<<<< HEAD\nanswered_at: 2026-11-28T10:00:00Z\n=======\n\
                      answered_at: 2026-11-28T11:00:00Z\n>>>>>>> origin/main\nanswer_version: 1\n";
        assert_eq!(conflict_marker(merged.as_bytes()), Some(2));
        let problems = parse(merged.as_bytes()).unwrap_err();
        assert_eq!(problems.len(), 1);
        assert_eq!(problems[0].code, Code::MergeConflict);
        assert_eq!(problems[0].line, Some(2));
        // diff3 style, CRLF.
        let diff3 = "a: 1\r\n<<<<<<< ours\r\nb: 1\r\n||||||| base\r\nb: 0\r\n=======\r\nb: 2\r\n>>>>>>>\r\n";
        assert_eq!(conflict_marker(diff3.as_bytes()), Some(2));
        // Not markers: indented, longer runs, a lone `=======` (a Markdown heading rule in a block scalar), an
        // opening marker without a closing one.
        for not in [
            "a: |\n  <<<<<<< x\n  >>>>>>> y\n",
            "<<<<<<<< x\n>>>>>>>> y\n",
            "a: |\n  Title\n  =======\n",
            "=======\n",
            "<<<<<<< x\nb: 1\n",
        ] {
            assert_eq!(conflict_marker(not.as_bytes()), None, "{not:?}");
        }
        // A file that parses is never a conflict, and a syntax error without markers stays one.
        assert!(parse(b"a: 1\n").is_ok());
        assert_eq!(parse(b"a: [\n").unwrap_err()[0].code, Code::YamlSyntax);
    }

    #[test]
    fn project_paths() {
        for ok in ["a", "src/a.rs", "a/.hidden", "a/...", "a b/c"] {
            assert!(is_project_path(ok), "{ok}");
        }
        for bad in ["", "/a", "a/", "a//b", "./a", "a/../b", "..", "a\0b"] {
            assert!(!is_project_path(bad), "{bad:?}");
        }
    }
}
