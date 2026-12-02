//! Writing an answer (T-M6-04, decision protocol §5.4, §7.3; REQ-DEC-06/-07 (H9)/-16, AC-M6-07/-08): the user's
//! answer or correction from Kodare's UI ([`answer`]), and an accepted proposal in auto mode ([`commit_proposal`]).
//!
//! Both run after Kodare's write gate let the folder through ([`super::gate`], the caller's) and do, one at a time in
//! this process ([`WRITES`]):
//!
//! 1. read the folder and derive its state again ([`status::read_folder`], [`status::derive_entries`]) — right before
//!    creating, so what the user saw is compared with what is there now;
//! 2. check the decision against what the UI showed — its hash (`changed`), its status (closed or invalid decisions
//!    are refused), the active answer version and its hash (`answeredMeanwhile` / `correctedMeanwhile`) — or, for a
//!    proposal, the auto level, the decision's eligibility and the proposal's hash (§7.3);
//! 3. build the answer (version = active + 1 or 1, `replaces_sha256`, `answered_at` now in UTC), emit it
//!    ([`yaml::emit_answer`]) and validate **the emitted bytes** with the one validator ([`validate_answer`],
//!    [`check_auto_answer`]) — the frontend's own checks are never trusted;
//! 4. create the file exclusively ([`super::gate::Writable::create`]): a name taken meanwhile is
//!    `answeredMeanwhile` / `correctedMeanwhile` and nothing is written.
//!
//! No existing file is ever modified, renamed or deleted (AC-M6-08). Recording the answer in the Activity (D-159) and
//! telling the decisions watcher are the app's, from [`Written`].

use std::ffi::OsStr;
use std::path::Path;
use std::sync::Mutex;
use std::time::SystemTime;

use serde::{Deserialize, Serialize};

use super::auto::{eligible, AutoSetting, IneligibleReason};
use super::create::CreateError;
use super::gate::{Writable, DECISIONS_DIR};
use super::model::{
    file_name, is_decision_id, Answer, AnsweredBy, Decision, FileKind, QuestionAnswer,
    SCHEMA_VERSION,
};
use super::seen::SeenCache;
use super::status::{self, DecisionState, ProposalStatus, Status, VersionStatus};
use super::validate::{check_auto_answer, validate_answer, Code, Problem, MAX_ANSWER_VERSION};
use super::yaml;

/// One answer write at a time in this process: two submits from two views (the widget and the Inbox window) are
/// checked and created in turn, so the second sees the first's file. Other processes are kept out by the AI
/// workspace's lock (Kodare) and the exclusive create (a racing hand-written file).
pub(crate) static WRITES: Mutex<()> = Mutex::new(());

/// What the user filled in (`decision_answer`): the answers in the file's spelling (§5.2, so the UI can send the
/// active answer back pre-filled, D-163), the optional reason for a correction, and the proposal the form showed as
/// a suggestion, if any (§7.3).
#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AnswerForm {
    pub answers: Vec<QuestionAnswer>,
    #[serde(default)]
    pub note: Option<String>,
    #[serde(default)]
    pub proposal_sha256: Option<String>,
}

/// What the UI showed when the form was opened: the decision file's hash and the active answer version with its
/// hash (both absent for a first answer).
#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Expected {
    pub decision_sha256: String,
    #[serde(default)]
    pub active_version: Option<u32>,
    #[serde(default)]
    pub active_sha256: Option<String>,
}

/// The result of `decision_answer` and `decision_commit_proposal`: the file written, or why nothing was.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    tag = "kind"
)]
pub enum AnswerOutcome {
    /// Created: `answerFile` in `decisions/`.
    Answered {
        decision_id: String,
        answer_file: String,
        answer_version: u32,
        answer_sha256: String,
    },
    /// The write gate refused (another project's owner record or lock, the AI workspace not `ok`, no `decisions/`).
    Gate { message: String },
    /// The decision file (or the proposal, or the active answer the form started from) is not what the UI showed.
    Changed { message: String },
    /// A first answer, but the decision was answered meanwhile (`activeVersion` the version there now).
    AnsweredMeanwhile {
        message: String,
        active_version: Option<u32>,
    },
    /// A correction, but another correction became active meanwhile.
    CorrectedMeanwhile {
        message: String,
        active_version: Option<u32>,
    },
    /// The decision cannot be answered: missing, invalid, withdrawn or superseded (`status`, when it exists).
    NotAnswerable {
        message: String,
        status: Option<Status>,
    },
    /// Auto mode: the level does not allow committing this proposal (or is off), the user paused it, or it has not
    /// been shown for the whole countdown yet; `reason` is what callers match on (WB-22), `message` is for people.
    NotEligible {
        reason: IneligibleReason,
        message: String,
    },
    /// The answer breaks the protocol's rules (§5): every problem, nothing written.
    Invalid { problems: Vec<Problem> },
    /// Reading the folder or creating the file failed; nothing was written (a file system without hard links
    /// among them).
    Io { message: String },
}

/// An answer file Kodare created: what the Activity record needs (the bytes actually written, D-159).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Written {
    pub decision_id: String,
    pub answer_version: u32,
    pub answer_file: String,
    pub answer_bytes: Vec<u8>,
    pub answer_sha256: String,
    /// The decision file's bytes the answer answers.
    pub decision_bytes: Vec<u8>,
    /// For an accepted proposal: the countdown that ran out.
    pub countdown_seconds: Option<u32>,
}

impl Written {
    pub fn outcome(&self) -> AnswerOutcome {
        AnswerOutcome::Answered {
            decision_id: self.decision_id.clone(),
            answer_file: self.answer_file.clone(),
            answer_version: self.answer_version,
            answer_sha256: self.answer_sha256.clone(),
        }
    }
}

/// The folder as it is now: its derived state and the decision file's bytes.
struct Now {
    inbox: status::Inbox,
    decision_bytes: Option<Vec<u8>>,
}

fn read(
    aiws: &Path,
    id: &str,
    now: SystemTime,
    seen: Option<&SeenCache>,
) -> Result<Now, AnswerOutcome> {
    let entries =
        status::read_folder(aiws, Path::new(DECISIONS_DIR)).map_err(|e| AnswerOutcome::Io {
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

/// The decision `id` if it can take an answer: it exists, its file is valid and readable, and it is neither closed
/// nor invalid. `checked` runs first, on the state (the hash check of [`answer`]).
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
                format!("{id} was withdrawn by Claude; nothing was written"),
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

/// The active version and its file's hash.
fn active(d: &DecisionState) -> Option<(u32, String)> {
    let v = d.active_version?;
    let a = d
        .answers
        .iter()
        .find(|a| a.version == v && a.state == VersionStatus::Active)?;
    Some((v, a.sha256.clone()?))
}

fn problem(code: Code, path: &str, message: String) -> Problem {
    Problem {
        code,
        path: path.into(),
        message,
        line: None,
        column: None,
    }
}

/// Emits `answer`, validates the bytes against `decision` (and its proposal for an automatic answer), and creates
/// the file.
fn write(
    w: &Writable,
    answer: Answer,
    decision: &Decision,
    decision_bytes: &[u8],
    decision_sha256: &str,
    proposal: Option<(&super::model::Proposal, &str)>,
) -> Result<Written, AnswerOutcome> {
    let id = answer.decision_id.clone();
    let version = answer.answer_version;
    let name = file_name(&id, &FileKind::Answer(version));
    let bytes = yaml::emit_answer(&answer).into_bytes();
    let checked = validate_answer(&name, &bytes, decision, decision_sha256).and_then(|a| {
        let p = check_auto_answer(&a, proposal);
        if p.is_empty() {
            Ok(a)
        } else {
            Err(p)
        }
    });
    if let Err(problems) = checked {
        return Err(AnswerOutcome::Invalid { problems });
    }
    match w.create(OsStr::new(&name), &bytes) {
        Ok(()) => Ok(Written {
            decision_id: id,
            answer_version: version,
            answer_sha256: super::validate::sha256_hex(&bytes),
            answer_file: name,
            answer_bytes: bytes,
            decision_bytes: decision_bytes.to_vec(),
            countdown_seconds: answer.countdown_seconds,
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

/// Answers (or corrects) the decision `id` in the AI workspace `aiws` (canonical; `w` its gated decisions folder)
/// with the user's `form`, provided the folder is still what `expected` says the UI showed. `now` is the answer's
/// time.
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
    let _one = WRITES.lock().unwrap_or_else(|e| e.into_inner());
    let state = read(aiws, id, now, None)?;
    let (d, decision, decision_bytes) = answerable(&state, id, |d| {
        // An edited decision file is answered against what the user read, or not at all (D-005).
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
    // A proposal shown as a suggestion is named only when it is this decision's valid proposal (§7.3).
    let proposal = d
        .proposal
        .as_ref()
        .filter(|p| p.state != ProposalStatus::Invalid);
    if let Some(named) = &form.proposal_sha256 {
        if proposal.and_then(|p| p.sha256.as_deref()) != Some(named.as_str()) {
            return Err(AnswerOutcome::Invalid {
                problems: vec![problem(
                    Code::ProposalMismatch,
                    "proposal_sha256",
                    "the proposal named is not this decision's valid proposal file".into(),
                )],
            });
        }
    }
    let decision_sha256 = expected.decision_sha256.clone();
    let answer = Answer {
        schema_version: SCHEMA_VERSION,
        decision_id: id.to_owned(),
        decision_sha256: decision_sha256.clone(),
        answered_at: status::rfc3339_utc(now),
        answer_version: version,
        replaces_sha256: active.map(|(_, sha)| sha),
        answered_by: AnsweredBy::User,
        proposal_sha256: form.proposal_sha256.clone(),
        countdown_seconds: None,
        answers: form.answers.clone(),
        note: form.note.clone(),
    };
    write(w, answer, decision, decision_bytes, &decision_sha256, None)
}

/// Commits the proposal of the decision `id` whose file hashes to `proposal_sha256` as answer version 1
/// (`answered_by: claude_auto`, §7.3) — called when the countdown the frontend showed ran out. Re-checks, under the
/// same serialisation as [`answer`]: the project's auto mode `auto` (level and countdown, read by the caller from
/// Kodare's config), that the decision is still pending and eligible at that level, that it was not edited after
/// Kodare first saw it (`seen`, the project's first-seen cache: an edit could have dropped `requires_human` or
/// changed `priority` after the user read it, F-M6-03), that the proposal is the open, valid one shown, and that no
/// answer exists.
pub fn commit_proposal(
    w: &Writable,
    aiws: &Path,
    id: &str,
    proposal_sha256: &str,
    auto: &AutoSetting,
    seen: Option<&SeenCache>,
    now: SystemTime,
) -> Result<Written, AnswerOutcome> {
    if !is_decision_id(id) {
        return Err(not_answerable(
            format!("\"{id}\" is not a decision ID"),
            None,
        ));
    }
    let _one = WRITES.lock().unwrap_or_else(|e| e.into_inner());
    let state = read(aiws, id, now, seen)?;
    let (d, decision, decision_bytes) = answerable(&state, id, |_| Ok(()))?;
    if d.status == Status::Answered || !d.answers.is_empty() {
        return Err(AnswerOutcome::AnsweredMeanwhile {
            message: format!("{id} has an answer already; the proposal was not committed"),
            active_version: d.active_version,
        });
    }
    // §7.1's rules as the CLI applies them when the proposal is written, with the proposal itself set aside (it is
    // what is committed here).
    let without_proposal = DecisionState {
        proposal: None,
        ..d.clone()
    };
    if let Err(why) = eligible(auto.level, &without_proposal) {
        return Err(AnswerOutcome::NotEligible {
            reason: why.reason,
            message: format!("{why}; the proposal stays a suggestion"),
        });
    }
    if d.edited_after_seen {
        return Err(AnswerOutcome::NotEligible {
            reason: IneligibleReason::EditedAfterSeen,
            message: format!(
                "{id} was changed after Kodare first showed it; only the user answers it now, the proposal stays a \
                 suggestion"
            ),
        });
    }
    let open = d.proposal.as_ref().filter(|p| {
        p.state == ProposalStatus::Open && p.sha256.as_deref() == Some(proposal_sha256)
    });
    let (Some(state), Some(sha)) = (open, d.sha256.as_deref()) else {
        return Err(AnswerOutcome::Changed {
            message: format!(
                "{id}'s proposal is not the one shown, or no longer open; nothing was written"
            ),
        });
    };
    let Some(proposal) = &state.proposal else {
        return Err(AnswerOutcome::Changed {
            message: format!("{id}'s proposal could not be read; nothing was written"),
        });
    };
    let answer = Answer {
        schema_version: SCHEMA_VERSION,
        decision_id: id.to_owned(),
        decision_sha256: sha.to_owned(),
        answered_at: status::rfc3339_utc(now),
        answer_version: 1,
        replaces_sha256: None,
        answered_by: AnsweredBy::ClaudeAuto,
        proposal_sha256: Some(proposal_sha256.to_owned()),
        countdown_seconds: Some(auto.countdown_seconds),
        answers: proposal.answers.clone(),
        note: None,
    };
    write(
        w,
        answer,
        decision,
        decision_bytes,
        sha,
        Some((proposal, proposal_sha256)),
    )
}
