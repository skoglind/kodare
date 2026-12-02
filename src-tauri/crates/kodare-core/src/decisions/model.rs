//! The typed decision-protocol files (decision protocol §4–§7, T-M6-01): a decision, its closure and Claude's
//! proposal; the answer is [`crate::decisions::answer`]'s (re-exported here). Values of these types come only out of
//! [`crate::decisions::validate`], so every one of them obeys the spec.
//!
//! The model is the decision's meaning, not its text: defaults are applied (`required: true`, `allow_other` per type,
//! `min_select` 1, `max_select` the option count, `max_length` 16384, a `yes_no` question without `options` gets
//! `yes` / `no` labelled "Yes" / "No"), and `x_` fields are dropped. The hash in an answer covers the file's bytes,
//! never this model. Serialised with the file's snake_case names (`--json` of the CLI, the app's wire).

use serde::Serialize;

pub use super::answer::{Answer, AnsweredBy, QuestionAnswer};

/// The only `schema_version` this Kodare reads (§3).
pub const SCHEMA_VERSION: u32 = 1;

/// A decision file `DEC-NNNNNN.decision.yaml` (§4.1).
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Decision {
    pub schema_version: u32,
    pub id: String,
    /// RFC 3339 with an explicit offset, as written.
    pub created_at: String,
    pub title: String,
    pub category: Category,
    pub priority: Priority,
    /// Task IDs that wait for the answer; non-empty exactly when `priority` is `blocking` (§4.1).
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
    /// The question with `id`.
    pub fn question(&self, id: &str) -> Option<&Question> {
        self.questions.iter().find(|q| q.id == id)
    }
}

/// `category` (§4.1).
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
    /// Every category with its file spelling.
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

/// `priority` (§4.1, D-164).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Priority {
    Blocking,
    Normal,
}

/// `context` (§4.2).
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

/// One `context.files` entry: a project file, relative to the project root, with an optional line (§4.2).
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct FileLink {
    pub path: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub line: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub note: Option<String>,
}

/// One question (§4.3), with its defaults applied.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Question {
    pub id: String,
    pub header: String,
    pub prompt: String,
    pub required: bool,
    #[serde(flatten)]
    pub kind: QuestionKind,
}

/// A question's type and the fields that belong to it (§4.3).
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
    /// `options` is always `yes`, `no` (in that order).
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
    /// The type as written in the file.
    pub fn type_name(&self) -> &'static str {
        match self {
            QuestionKind::Single { .. } => "single",
            QuestionKind::Multiple { .. } => "multiple",
            QuestionKind::YesNo { .. } => "yes_no",
            QuestionKind::Text { .. } => "text",
        }
    }

    /// The options of a choice question (empty for `text`).
    pub fn options(&self) -> &[QuestionOption] {
        match self {
            QuestionKind::Single { options, .. }
            | QuestionKind::Multiple { options, .. }
            | QuestionKind::YesNo { options, .. } => options,
            QuestionKind::Text { .. } => &[],
        }
    }

    /// Whether "Other" free text is offered (always false for `text`).
    pub fn allow_other(&self) -> bool {
        match self {
            QuestionKind::Single { allow_other, .. }
            | QuestionKind::Multiple { allow_other, .. }
            | QuestionKind::YesNo { allow_other, .. } => *allow_other,
            QuestionKind::Text { .. } => false,
        }
    }
}

/// One option of a choice question (§4.4).
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct QuestionOption {
    pub id: String,
    pub label: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub preview: Option<Preview>,
}

/// An option's preview, rendered inert (§4.4, REQ-DEC-17).
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Preview {
    pub kind: PreviewKind,
    /// Only with [`PreviewKind::Code`].
    #[serde(skip_serializing_if = "Option::is_none")]
    pub language: Option<String>,
    pub content: String,
}

/// `preview.kind`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum PreviewKind {
    Markdown,
    Code,
}

/// One `recommendation` entry (§4.5): options for a choice question, `text` for a text question.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Recommendation {
    pub question_id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub option_ids: Option<Vec<String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub text: Option<String>,
    pub rationale: String,
}

/// A closure file `DEC-NNNNNN.closed.yaml` (§6).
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

/// `status` of a closure file.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum ClosureStatus {
    Withdrawn,
    Superseded,
}

/// Claude's proposed answer `DEC-NNNNNN.proposed.yaml` in auto mode (§7.2).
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

/// Claude's mark `DEC-NNNNNN.used.yaml` (§6a, DEC-000014 `archive`, T-INV-50): Claude Code has acted on the answer
/// whose file hashes to `answer_sha256`. Written only by `kodare-decision used`; once it names the active answer,
/// Kodare may move the decision to the archive.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct UsedMark {
    pub schema_version: u32,
    pub decision_id: String,
    pub decision_sha256: String,
    /// SHA-256 of the answer version Claude acted on (the active one when it was marked).
    pub answer_sha256: String,
    pub used_at: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub note: Option<String>,
}

/// What a protocol file is, by its name (§2).
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum FileKind {
    Decision,
    /// An answer version (1 for `DEC-NNNNNN.answer.yaml`, n for `.answer.<n>.yaml`).
    Answer(u32),
    Closed,
    Proposed,
    /// Claude's mark that it has acted on the active answer (`kodare-decision used`, §6a, T-INV-50).
    Used,
}

/// A file name in `decisions/` (§2).
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum FileName {
    /// A protocol file: its decision ID and kind.
    Protocol { id: String, kind: FileKind },
    /// Looks like a protocol file but is not one exactly (`DEC-12.decision.yaml`, `DEC-000012.answer.02.yaml`,
    /// `DEC-000012.answer.yml`): listed `invalid`, `bad_file_name`.
    Malformed,
    /// Any other file: `ignored`.
    Other,
}

impl FileName {
    /// Classifies a bare file name (no folder).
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

/// `2`..`9999` without a leading zero (version 1 has no number, §2).
fn answer_number(s: &str) -> Option<u32> {
    let valid = !s.is_empty() && s.len() <= 4 && s.bytes().all(|b| b.is_ascii_digit());
    let n: u32 = s.parse().ok().filter(|_| valid && !s.starts_with('0'))?;
    (n >= 2).then_some(n)
}

/// `DEC-NNNNNN`, not `DEC-000000` (§3).
pub fn is_decision_id(s: &str) -> bool {
    s.strip_prefix("DEC-")
        .is_some_and(|d| d.len() == 6 && d.bytes().all(|b| b.is_ascii_digit()) && d != "000000")
}

/// The file name of a decision's file of `kind`.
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn file_names() {
        let p = |id: &str, kind| FileName::Protocol {
            id: id.into(),
            kind,
        };
        for (name, want) in [
            (
                "DEC-000012.decision.yaml",
                p("DEC-000012", FileKind::Decision),
            ),
            (
                "DEC-000012.answer.yaml",
                p("DEC-000012", FileKind::Answer(1)),
            ),
            (
                "DEC-000012.answer.2.yaml",
                p("DEC-000012", FileKind::Answer(2)),
            ),
            (
                "DEC-999999.answer.9999.yaml",
                p("DEC-999999", FileKind::Answer(9999)),
            ),
            ("DEC-000012.closed.yaml", p("DEC-000012", FileKind::Closed)),
            (
                "DEC-000012.proposed.yaml",
                p("DEC-000012", FileKind::Proposed),
            ),
            ("DEC-000012.used.yaml", p("DEC-000012", FileKind::Used)),
            ("DEC-12.decision.yaml", FileName::Malformed),
            ("DEC-000000.decision.yaml", FileName::Malformed),
            ("DEC-000012.answer.1.yaml", FileName::Malformed),
            ("DEC-000012.answer.02.yaml", FileName::Malformed),
            ("DEC-000012.answer.10000.yaml", FileName::Malformed),
            ("DEC-000012.answer.yml", FileName::Malformed),
            ("DEC-000012.notes.yaml", FileName::Malformed),
            ("DEC-000012.decision.yaml.yaml", FileName::Malformed),
            ("README.md", FileName::Other),
            ("DEC-000012.md", FileName::Other),
            ("dec-000012.decision.yaml", FileName::Other),
        ] {
            assert_eq!(FileName::parse(name), want, "{name}");
            if let FileName::Protocol { id, kind } = want {
                assert_eq!(file_name(&id, &kind), name);
            }
        }
    }
}
