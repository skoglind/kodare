//! An answer file as data. The field order is the protocol's, which is also the order written; the
//! rules are the validator's.

use serde::{Deserialize, Serialize};

/// The user in Kodare's UI, or, in files from the time of auto mode, an accepted proposal.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum AnsweredBy {
    User,
    ClaudeAuto,
}

impl AnsweredBy {
    pub fn as_str(self) -> &'static str {
        match self {
            AnsweredBy::User => "user",
            AnsweredBy::ClaudeAuto => "claude_auto",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Answer {
    pub schema_version: u32,
    pub decision_id: String,
    pub decision_sha256: String,
    /// RFC 3339 with an explicit offset; kept as written, as the hash covers the bytes.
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
    /// The user's own words, of an answer given in the chat. `x_`: a Kodare that does not know the
    /// field reads the answer without it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub x_said_in_chat: Option<String>,
}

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
