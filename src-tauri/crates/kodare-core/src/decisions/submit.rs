//! Writing the user's answer or correction, from Kodare's UI ([`answer`]) or as given in the chat
//! ([`answer_in_chat`]). The folder is derived again right before, and compared with what the user
//! saw; the emitted bytes are validated and the file created exclusively. No existing file is ever
//! changed.

use crate::sync::lock;
use std::ffi::OsStr;
use std::path::Path;
use std::sync::Mutex;
use std::time::SystemTime;

use serde::{Deserialize, Serialize};

use super::emit;
use super::gate::{Writable, DECISIONS_DIR};
use super::model::{
    file_name, is_decision_id, Answer, AnsweredBy, Decision, FileKind, QuestionAnswer,
    SCHEMA_VERSION,
};
use super::seen::SeenCache;
use super::status::{self, DecisionState, Status, VersionStatus};
use super::validate::{validate_answer, MAX_ANSWER_VERSION};
use crate::records::check::Problem;
use crate::records::create::CreateError;
use crate::time::rfc3339_utc;

/// Two submits from two windows are checked and created in turn, so the second sees the first's
/// file. Other processes are kept out by the AI workspace's lock and the exclusive create.
pub(crate) static WRITES: Mutex<()> = Mutex::new(());

/// In the file's spelling, so the UI can send the active answer back pre-filled.
#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AnswerForm {
    pub answers: Vec<QuestionAnswer>,
    #[serde(default)]
    pub note: Option<String>,
}

/// What the UI showed when the form was opened; no active answer for a first one.
#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Expected {
    pub decision_sha256: String,
    #[serde(default)]
    pub active_version: Option<u32>,
    #[serde(default)]
    pub active_sha256: Option<String>,
}

/// The file written, or why nothing was.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    tag = "kind"
)]
pub enum AnswerOutcome {
    /// `answerFile`: in `decisions/`.
    Answered {
        decision_id: String,
        answer_file: String,
        answer_version: u32,
    },
    /// Another project's owner record or lock, the AI workspace not `ok`, or no `decisions/`.
    Gate { message: String },
    /// The decision file, the proposal or the active answer is not what the UI showed.
    Changed { message: String },
    /// `activeVersion`: the version there now.
    AnsweredMeanwhile {
        message: String,
        active_version: Option<u32>,
    },
    /// Another correction became active meanwhile.
    CorrectedMeanwhile {
        message: String,
        active_version: Option<u32>,
    },
    /// Missing, invalid, withdrawn or superseded (`status`, when it exists).
    NotAnswerable {
        message: String,
        status: Option<Status>,
    },
    /// Every problem; nothing written.
    Invalid { problems: Vec<Problem> },
    /// Nothing was written.
    Io { message: String },
}

/// What the Activity record needs.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Written {
    pub decision_id: String,
    pub answer_version: u32,
    pub answer_file: String,
    pub answer_bytes: Vec<u8>,
    pub answer_sha256: String,
    pub decision_bytes: Vec<u8>,
}

impl Written {
    pub fn outcome(&self) -> AnswerOutcome {
        AnswerOutcome::Answered {
            decision_id: self.decision_id.clone(),
            answer_file: self.answer_file.clone(),
            answer_version: self.answer_version,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ChatForm {
    pub answers: Vec<QuestionAnswer>,
    /// The user's own words.
    pub said: String,
}

/// As it is now.
struct Now {
    inbox: status::Inbox,
    decision_bytes: Option<Vec<u8>>,
}

fn read(
    aiws: &Path,
    folder: &Path,
    id: &str,
    now: SystemTime,
    seen: Option<&SeenCache>,
) -> Result<Now, AnswerOutcome> {
    let entries = status::read_folder(aiws, folder).map_err(|e| AnswerOutcome::Io {
        message: format!(
            "the decisions folder in {} could not be read ({e}); nothing was written",
            aiws.display()
        ),
    })?;
    let name = file_name(id, &FileKind::Decision);
    let decision_bytes = entries
        .iter()
        .find(|e| e.name == OsStr::new(&name))
        .and_then(|e| e.read.as_ref())
        .and_then(|r| r.as_ref().ok())
        .map(|f| f.bytes.clone());
    Ok(Now {
        inbox: status::derive_entries(entries, now, seen),
        decision_bytes,
    })
}

fn not_answerable(message: String, status: Option<Status>) -> AnswerOutcome {
    AnswerOutcome::NotAnswerable { message, status }
}

/// Its file is valid and readable, and it is neither closed nor invalid. `checked` runs first, on
/// the state.
fn answerable<'a>(
    now: &'a Now,
    id: &str,
    checked: impl FnOnce(&DecisionState) -> Result<(), AnswerOutcome>,
) -> Result<(&'a DecisionState, &'a Decision, &'a [u8]), AnswerOutcome> {
    let Some(d) = now.inbox.decision(id).filter(|d| d.file.is_some()) else {
        return Err(not_answerable(
            format!("there is no decision {id}; nothing was written"),
            None,
        ));
    };
    checked(d)?;
    match d.status {
        Status::Superseded => {
            let by = if d.superseded_by.is_empty() {
                String::new()
            } else {
                format!(" by {}", d.superseded_by.join(", "))
            };
            return Err(not_answerable(
                format!("{id} was superseded{by}; answer the newer decision instead. Nothing was written."),
                Some(d.status),
            ));
        }
        Status::Withdrawn => {
            return Err(not_answerable(
                format!("{id} was withdrawn by the agent; nothing was written"),
                Some(d.status),
            ))
        }
        Status::Invalid => {
            return Err(not_answerable(
                format!("{id} is invalid and cannot be answered; nothing was written"),
                Some(d.status),
            ))
        }
        Status::Pending | Status::Answered => {}
    }
    match (&d.decision, &now.decision_bytes) {
        (Some(decision), Some(bytes)) => Ok((d, decision, bytes)),
        _ => Err(not_answerable(
            format!("{id} could not be read; nothing was written"),
            Some(d.status),
        )),
    }
}

fn active(d: &DecisionState) -> Option<(u32, String)> {
    let v = d.active_version?;
    let a = d
        .answers
        .iter()
        .find(|a| a.version == v && a.state == VersionStatus::Active)?;
    Some((v, a.sha256.clone()?))
}

/// `before` gets the SHA-256 of the bytes just before the file is created.
fn write(
    w: &Writable,
    answer: Answer,
    decision: &Decision,
    decision_bytes: &[u8],
    decision_sha256: &str,
    before: impl FnOnce(&str),
) -> Result<Written, AnswerOutcome> {
    let id = answer.decision_id.clone();
    let version = answer.answer_version;
    let name = file_name(&id, &FileKind::Answer(version));
    let bytes = emit::emit_answer(&answer).into_bytes();
    let checked = validate_answer(&name, &bytes, decision, decision_sha256);
    if let Err(problems) = checked {
        return Err(AnswerOutcome::Invalid { problems });
    }
    let answer_sha256 = crate::hex::sha256_hex(&bytes);
    before(&answer_sha256);
    match w.create(OsStr::new(&name), &bytes) {
        Ok(()) => Ok(Written {
            decision_id: id,
            answer_version: version,
            answer_sha256,
            answer_file: name,
            answer_bytes: bytes,
            decision_bytes: decision_bytes.to_vec(),
        }),
        Err(CreateError::Exists(_)) if version == 1 => Err(AnswerOutcome::AnsweredMeanwhile {
            message: format!(
                "{id} was answered meanwhile ({name} appeared); your answer was not saved"
            ),
            active_version: None,
        }),
        Err(CreateError::Exists(_)) => Err(AnswerOutcome::CorrectedMeanwhile {
            message: format!(
                "{id} was corrected meanwhile ({name} appeared); your correction was not saved"
            ),
            active_version: None,
        }),
        Err(e) => Err(AnswerOutcome::Io {
            message: e.to_string(),
        }),
    }
}

/// Only while the folder is still what `expected` says the UI showed. `aiws`: canonical; `w`: its
/// gated decisions folder.
pub fn answer(
    w: &Writable,
    aiws: &Path,
    id: &str,
    form: &AnswerForm,
    expected: &Expected,
    now: SystemTime,
) -> Result<Written, AnswerOutcome> {
    if !is_decision_id(id) {
        return Err(not_answerable(
            format!("\"{id}\" is not a decision ID"),
            None,
        ));
    }
    let _one = lock(&WRITES);
    let state = read(aiws, Path::new(DECISIONS_DIR), id, now, None)?;
    let (d, decision, decision_bytes) = answerable(&state, id, |d| {
        // An edited decision file is answered against what the user read, or not at all.
        if d.sha256.as_deref() != Some(expected.decision_sha256.as_str()) {
            return Err(AnswerOutcome::Changed {
                message: format!(
                    "{id} was changed after it was shown; read it again before answering. Nothing was written."
                ),
            });
        }
        Ok(())
    })?;
    let active = active(d);
    let version = match (expected.active_version, &active) {
        (None, None) => 1,
        (None, Some((v, _))) => {
            return Err(AnswerOutcome::AnsweredMeanwhile {
                message: format!(
                    "{id} was answered meanwhile (version {v}); your answer was not saved"
                ),
                active_version: Some(*v),
            })
        }
        (Some(e), Some((v, sha)))
            if e == *v && expected.active_sha256.as_deref() == Some(sha.as_str()) =>
        {
            v + 1
        }
        (Some(_), Some((v, _))) => {
            return Err(AnswerOutcome::CorrectedMeanwhile {
                message: format!(
                    "{id}'s answer changed meanwhile (version {v} is active now); your correction was not saved"
                ),
                active_version: Some(*v),
            })
        }
        (Some(e), None) => {
            return Err(AnswerOutcome::Changed {
                message: format!(
                    "answer version {e} of {id} is no longer active; read the decision again. Nothing was written."
                ),
            })
        }
    };
    if i64::from(version) > MAX_ANSWER_VERSION {
        return Err(not_answerable(
            format!("{id} has reached the last answer version ({MAX_ANSWER_VERSION})"),
            Some(d.status),
        ));
    }
    let decision_sha256 = expected.decision_sha256.clone();
    let answer = Answer {
        schema_version: SCHEMA_VERSION,
        decision_id: id.to_owned(),
        decision_sha256: decision_sha256.clone(),
        answered_at: rfc3339_utc(now),
        answer_version: version,
        replaces_sha256: active.map(|(_, sha)| sha),
        answered_by: AnsweredBy::User,
        proposal_sha256: None,
        countdown_seconds: None,
        answers: form.answers.clone(),
        note: form.note.clone(),
        x_said_in_chat: None,
    };
    write(
        w,
        answer,
        decision,
        decision_bytes,
        &decision_sha256,
        |_| (),
    )
}

/// A first answer only; a correction is made in the Inbox. `record` gets the file's SHA-256 before
/// the file is there: whoever sees the file finds the record too.
pub fn answer_in_chat(
    w: &Writable,
    id: &str,
    form: ChatForm,
    now: SystemTime,
    record: impl FnOnce(&str),
) -> Result<Written, AnswerOutcome> {
    let (Some(aiws), Some(folder)) = (w.path().parent(), w.path().file_name()) else {
        return Err(not_answerable("no decisions folder".into(), None));
    };
    let _one = lock(&WRITES);
    let state = read(aiws, Path::new(folder), id, now, None)?;
    let (d, decision, decision_bytes) = answerable(&state, id, |_| Ok(()))?;
    if let Some(v) = d.active_version {
        return Err(AnswerOutcome::AnsweredMeanwhile {
            message: format!(
                "{id} is answered already (version {v}); the user corrects an answer in Kodare's Decision Inbox. \
                 Nothing was written."
            ),
            active_version: Some(v),
        });
    }
    let decision_sha256 = crate::hex::sha256_hex(decision_bytes);
    let answer = Answer {
        schema_version: SCHEMA_VERSION,
        decision_id: id.to_owned(),
        decision_sha256: decision_sha256.clone(),
        answered_at: rfc3339_utc(now),
        answer_version: 1,
        replaces_sha256: None,
        answered_by: AnsweredBy::User,
        proposal_sha256: None,
        countdown_seconds: None,
        answers: form.answers,
        note: None,
        x_said_in_chat: Some(form.said),
    };
    write(
        w,
        answer,
        decision,
        decision_bytes,
        &decision_sha256,
        record,
    )
}
