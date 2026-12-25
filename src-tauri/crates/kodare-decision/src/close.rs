//! `withdraw` and `supersede`: the closure file of a pending decision. An answered one is refused:
//! to reconsider it, create a new decision with `supersedes`.

use std::time::SystemTime;

use kodare_core::decisions::emit::emit_closure;
use kodare_core::decisions::model::{file_name, Closure, ClosureStatus, FileKind, SCHEMA_VERSION};
use kodare_core::decisions::status::{DecisionState, ReasonCode, Status};
use kodare_core::decisions::validate::validate_closure;
use kodare_core::time::rfc3339_utc;

use crate::folder::Ctx;
use crate::report;

/// Not merely an ID other files name.
fn has_valid_file(d: &DecisionState) -> bool {
    d.decision.is_some()
        && !d
            .reasons
            .iter()
            .any(|r| matches!(r.code, ReasonCode::DecisionFile | ReasonCode::DuplicateId))
}

/// None: it can be closed.
fn not_closable(d: &DecisionState) -> Option<String> {
    if let Some(c) = &d.closure {
        return Some(format!(
            "{} has a closure file already ({}); a closure is final",
            d.id, c.file
        ));
    }
    match d.status {
        Status::Pending => None,
        Status::Answered => Some(format!(
            "{} is already answered — create a new decision with `supersedes: [{}]` instead",
            d.id, d.id
        )),
        Status::Superseded => Some(format!(
            "{} is already superseded by {}",
            d.id,
            d.superseded_by.join(", ")
        )),
        Status::Withdrawn => Some(format!("{} is already withdrawn", d.id)),
        Status::Invalid => Some(format!(
            "{} is invalid (run kodare-decision validate); only a pending decision can be closed",
            d.id
        )),
    }
}

pub fn run(ctx: &Ctx, id: &str, by: Option<&str>, reason: Option<&str>) -> u8 {
    let w = match ctx.gate() {
        Ok(w) => w,
        Err(why) => return report::refuse(&why),
    };
    let inbox = match ctx.derive() {
        Ok(i) => i,
        Err(why) => return report::refuse(&why),
    };
    let Some(d) = inbox
        .decision(id)
        .filter(|d| has_valid_file(d) || d.file.is_some())
    else {
        return report::refuse(&ctx.no_decision(&inbox, id));
    };
    if let Some(why) = not_closable(d) {
        return report::refuse(&why);
    }
    let (Some(decision), Some(sha)) = (&d.decision, &d.sha256) else {
        return report::refuse(&format!("{id} has no valid decision file"));
    };
    if let Some(by) = by {
        if by == id {
            return report::refuse("a decision cannot be superseded by itself");
        }
        if !inbox.decision(by).is_some_and(has_valid_file) {
            return report::refuse(&format!(
                "--by {by}: no valid decision {by} in {} (create the new decision first)",
                ctx.decisions().display()
            ));
        }
    }
    let closure = Closure {
        schema_version: SCHEMA_VERSION,
        decision_id: id.to_owned(),
        decision_sha256: sha.clone(),
        closed_at: rfc3339_utc(SystemTime::now()),
        status: if by.is_some() {
            ClosureStatus::Superseded
        } else {
            ClosureStatus::Withdrawn
        },
        superseded_by: by.map(str::to_owned),
        reason: reason.map(str::to_owned),
    };
    let bytes = emit_closure(&closure);
    let name = file_name(id, &FileKind::Closed);
    let what = if by.is_some() {
        "superseded"
    } else {
        "withdrawn"
    };
    report::write_record(
        &w,
        &name,
        &bytes,
        validate_closure(&name, bytes.as_bytes(), decision, sha),
        (id, "closure", "closed"),
        &format!("{id} {what}"),
    )
}
