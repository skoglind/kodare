//! The answer file (`DEC-NNNNNN.answer.yaml` / `.answer.<n>.yaml`, decision protocol §5): the shape Kodare writes
//! with [`crate::decisions::yaml::emit_answer`] and reads with [`crate::decisions::yaml::parse`]. Field order here is
//! the order of §5.1 / §5.2, which is also the emitted order. Validation against the decision (§5.3, the chain of
//! §5.4, unknown and `x_` fields) is T-M6-01's; this is only the data.

use serde::{Deserialize, Serialize};

/// Who gave the answer (§5.1): the user in Kodare's UI, or an accepted proposal in auto mode (§7, D-165).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum AnsweredBy {
    User,
    ClaudeAuto,
}

impl AnsweredBy {
    /// The value as written in the file.
    pub fn as_str(self) -> &'static str {
        match self {
            AnsweredBy::User => "user",
            AnsweredBy::ClaudeAuto => "claude_auto",
        }
    }
}

/// One answer file (§5.1).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Answer {
    pub schema_version: u32,
    pub decision_id: String,
    pub decision_sha256: String,
    /// RFC 3339 with an explicit offset; kept as written (the hash covers the bytes).
    pub answered_at: String,
    pub answer_version: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub replaces_sha256: Option<String>,
    pub answered_by: AnsweredBy,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub proposal_sha256: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub countdown_seconds: Option<u32>,
    pub answers: Vec<QuestionAnswer>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub note: Option<String>,
}

/// The answer to one question (§5.2).
#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
pub struct QuestionAnswer {
    pub question_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub option_ids: Option<Vec<String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub other_text: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub text: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub comment: Option<String>,
}
