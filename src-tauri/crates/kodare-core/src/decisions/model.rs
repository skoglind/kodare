//! The decision-protocol files as types. Values come only out of [`crate::decisions::validate`], so
//! each one obeys the protocol; defaults are applied and `x_` fields dropped. An answer's hash
//! covers the file's bytes, never this model. Serialised with the file's snake_case names.

use serde::Serialize;

pub use super::answer::{Answer, AnsweredBy, QuestionAnswer};

/// The only one this Kodare reads.
pub use crate::records::SCHEMA_VERSION;

/// `DEC-NNNNNN.decision.yaml`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Decision {
    pub schema_version: u32,
    pub id: String,
    /// RFC 3339 with an explicit offset, as written.
    pub created_at: String,
    pub title: String,
    pub category: Category,
    pub priority: Priority,
    /// Task IDs that wait for the answer; non-empty exactly when `priority` is `blocking`.
    pub blocking: Vec<String>,
    pub context: Context,
    pub questions: Vec<Question>,
    /// At most one entry per question, in the file's order.
    pub recommendation: Vec<Recommendation>,
    pub supersedes: Vec<String>,
    pub related: Vec<String>,
    pub requires_human: bool,
}

impl Decision {
    pub fn question(&self, id: &str) -> Option<&Question> {
        self.questions.iter().find(|q| q.id == id)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Category {
    Product,
    Architecture,
    Security,
    DataModel,
    Persistence,
    Interface,
    Dependency,
    Compatibility,
    Requirements,
    Maintenance,
    Other,
}

impl Category {
    /// With its file spelling.
    pub const ALL: [(&'static str, Category); 11] = [
        ("product", Category::Product),
        ("architecture", Category::Architecture),
        ("security", Category::Security),
        ("data_model", Category::DataModel),
        ("persistence", Category::Persistence),
        ("interface", Category::Interface),
        ("dependency", Category::Dependency),
        ("compatibility", Category::Compatibility),
        ("requirements", Category::Requirements),
        ("maintenance", Category::Maintenance),
        ("other", Category::Other),
    ];
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Priority {
    Blocking,
    Normal,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Context {
    pub description: String,
    pub why_human_input: String,
    pub impact: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub task_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub alternatives: Option<String>,
    pub files: Vec<FileLink>,
}

/// A project file, relative to the project root.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct FileLink {
    pub path: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub line: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub note: Option<String>,
}

/// With its defaults applied.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Question {
    pub id: String,
    pub header: String,
    pub prompt: String,
    pub required: bool,
    #[serde(flatten)]
    pub kind: QuestionKind,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum QuestionKind {
    Single {
        options: Vec<QuestionOption>,
        allow_other: bool,
    },
    Multiple {
        options: Vec<QuestionOption>,
        allow_other: bool,
        min_select: u32,
        max_select: u32,
    },
    /// `options` is always `yes`, `no`, in that order.
    YesNo {
        options: Vec<QuestionOption>,
        allow_other: bool,
    },
    Text {
        multiline: bool,
        max_length: u32,
        #[serde(skip_serializing_if = "Option::is_none")]
        placeholder: Option<String>,
    },
}

impl QuestionKind {
    pub fn type_name(&self) -> &'static str {
        match self {
            QuestionKind::Single { .. } => "single",
            QuestionKind::Multiple { .. } => "multiple",
            QuestionKind::YesNo { .. } => "yes_no",
            QuestionKind::Text { .. } => "text",
        }
    }

    /// Empty for `text`.
    pub fn options(&self) -> &[QuestionOption] {
        match self {
            QuestionKind::Single { options, .. }
            | QuestionKind::Multiple { options, .. }
            | QuestionKind::YesNo { options, .. } => options,
            QuestionKind::Text { .. } => &[],
        }
    }

    /// Always false for `text`.
    pub fn allow_other(&self) -> bool {
        match self {
            QuestionKind::Single { allow_other, .. }
            | QuestionKind::Multiple { allow_other, .. }
            | QuestionKind::YesNo { allow_other, .. } => *allow_other,
            QuestionKind::Text { .. } => false,
        }
    }
}

/// Of a choice question.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct QuestionOption {
    pub id: String,
    pub label: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub preview: Option<Preview>,
}

/// Rendered inert.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Preview {
    pub kind: PreviewKind,
    /// Only with [`PreviewKind::Code`].
    #[serde(skip_serializing_if = "Option::is_none")]
    pub language: Option<String>,
    pub content: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum PreviewKind {
    Markdown,
    Code,
}

/// Options for a choice question, `text` for a text question.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Recommendation {
    pub question_id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub option_ids: Option<Vec<String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub text: Option<String>,
    pub rationale: String,
}

/// `DEC-NNNNNN.closed.yaml`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Closure {
    pub schema_version: u32,
    pub decision_id: String,
    pub decision_sha256: String,
    pub closed_at: String,
    pub status: ClosureStatus,
    /// Present exactly when `status` is `superseded`.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub superseded_by: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum ClosureStatus {
    Withdrawn,
    Superseded,
}

/// Claude's proposed answer `DEC-NNNNNN.proposed.yaml`, from the time of auto mode; still read and
/// shown.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Proposal {
    pub schema_version: u32,
    pub decision_id: String,
    pub decision_sha256: String,
    pub proposed_at: String,
    pub answers: Vec<QuestionAnswer>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub rationale: Option<String>,
}

/// `DEC-NNNNNN.used.yaml`, written by `kodare-decision used`: Claude Code has acted on the answer
/// whose file hashes to `answer_sha256`, so Kodare may archive the decision.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct UsedMark {
    pub schema_version: u32,
    pub decision_id: String,
    pub decision_sha256: String,
    /// Of the version that was active when it was marked.
    pub answer_sha256: String,
    pub used_at: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub note: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum FileKind {
    Decision,
    /// 1 for `DEC-NNNNNN.answer.yaml`, n for `.answer.<n>.yaml`.
    Answer(u32),
    Closed,
    Proposed,
    /// Claude has acted on the active answer.
    Used,
}

/// In `decisions/`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum FileName {
    /// With its decision ID and kind.
    Protocol { id: String, kind: FileKind },
    /// Looks like a protocol file but is not one exactly (`DEC-12.decision.yaml`,
    /// `DEC-000012.answer.02.yaml`): listed as invalid.
    Malformed,
    /// Any other file: ignored.
    Other,
}

impl FileName {
    pub fn parse(name: &str) -> FileName {
        if !name.starts_with("DEC-") || !(name.ends_with(".yaml") || name.ends_with(".yml")) {
            return FileName::Other;
        }
        let Some(rest) = name.strip_suffix(".yaml") else {
            return FileName::Malformed;
        };
        let (id, kind) = rest.split_at(rest.find('.').unwrap_or(rest.len()));
        if !is_decision_id(id) {
            return FileName::Malformed;
        }
        let kind = match kind {
            ".decision" => FileKind::Decision,
            ".answer" => FileKind::Answer(1),
            ".closed" => FileKind::Closed,
            ".proposed" => FileKind::Proposed,
            ".used" => FileKind::Used,
            _ => match kind.strip_prefix(".answer.").and_then(answer_number) {
                Some(n) => FileKind::Answer(n),
                None => return FileName::Malformed,
            },
        };
        FileName::Protocol {
            id: id.to_owned(),
            kind,
        }
    }
}

/// `2`..`9999` without a leading zero: version 1 has no number.
fn answer_number(s: &str) -> Option<u32> {
    let valid = !s.is_empty() && s.len() <= 4 && s.bytes().all(|b| b.is_ascii_digit());
    let n: u32 = s.parse().ok().filter(|_| valid && !s.starts_with('0'))?;
    (n >= 2).then_some(n)
}

/// `DEC-NNNNNN`, not `DEC-000000`.
pub fn is_decision_id(s: &str) -> bool {
    s.strip_prefix("DEC-")
        .is_some_and(|d| d.len() == 6 && d.bytes().all(|b| b.is_ascii_digit()) && d != "000000")
}

pub fn file_name(id: &str, kind: &FileKind) -> String {
    match kind {
        FileKind::Decision => format!("{id}.decision.yaml"),
        FileKind::Answer(1) => format!("{id}.answer.yaml"),
        FileKind::Answer(n) => format!("{id}.answer.{n}.yaml"),
        FileKind::Closed => format!("{id}.closed.yaml"),
        FileKind::Proposed => format!("{id}.proposed.yaml"),
        FileKind::Used => format!("{id}.used.yaml"),
    }
}
