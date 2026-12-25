//! The user's answer or correction, from Kodare's page: through the write gate, as a new,
//! exclusively created file. The Activity record of it is what proves later where the answer came
//! from.

use std::path::Path;
use std::time::SystemTime;

pub use kodare_core::decisions::submit::{AnswerForm, AnswerOutcome, Expected, Written};

use crate::activity::{Activity, AnsweredData};
use crate::aiws::At;
use kodare_core::decisions::{gate, submit};

/// Runs `f` on the decisions folder behind Kodare's write gate, then records what was written.
fn gated(
    at: &At<'_>,
    activity: &Activity,
    f: impl FnOnce(&gate::Writable, &Path) -> Result<Written, AnswerOutcome>,
) -> (AnswerOutcome, Option<Written>) {
    let status = crate::aiws::resolve_at(at);
    let writable = match gate::gate_with(at.locks, &status, &at.project_id, &at.root) {
        Ok(w) => w,
        Err(refusal) => {
            return (
                AnswerOutcome::Gate {
                    message: refusal.message(),
                },
                None,
            )
        }
    };
    match f(&writable, &status.canonical) {
        Ok(written) => {
            let data = AnsweredData::new(
                &written.decision_id,
                written.answer_version,
                &written.answer_file,
                &written.answer_bytes,
                &written.decision_bytes,
            );
            activity.record_answer(&at.root, &data);
            (written.outcome(), Some(written))
        }
        Err(outcome) => (outcome, None),
    }
}

/// Checked against `expected`, what the page showed.
pub fn answer_at(
    at: &At<'_>,
    activity: &Activity,
    decision_id: &str,
    form: &AnswerForm,
    expected: &Expected,
    now: SystemTime,
) -> (AnswerOutcome, Option<Written>) {
    gated(at, activity, |w, aiws| {
        submit::answer(w, aiws, decision_id, form, expected, now)
    })
}
