//! `withdraw <id> [--reason <text>]` and `supersede <id> --by <id> [--reason <text>]`: the closure file
//! `DEC-NNNNNN.closed.yaml` (§6, D-164, D-166) for a pending decision, created exclusively through the write gate.
//! An answered, closed or invalid decision is refused (to reconsider an answered one, create a new decision with
//! `supersedes`); `--by` must name an existing decision whose file is valid.

use std::ffi::OsStr;
use std::time::SystemTime;

use kodare_core::decisions::create::CreateError;
use kodare_core::decisions::model::{file_name, Closure, ClosureStatus, FileKind, SCHEMA_VERSION};
use kodare_core::decisions::status::{rfc3339_utc, DecisionState, ReasonCode, Status};
use kodare_core::decisions::validate::validate_closure;
use kodare_core::decisions::yaml::emit_closure;

use crate::folder::Ctx;
use crate::report::{self, problem_line, OK, PROBLEMS};

/// Whether `d` has a valid decision file of its own (not merely an ID other files name).
fn has_valid_file(d: &DecisionState) -> bool {
    d.decision.is_some()
        && !d
            .reasons
            .iter()
            .any(|r| matches!(r.code, ReasonCode::DecisionFile | ReasonCode::DuplicateId))
}

/// Why `d` cannot be closed now, if it cannot.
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
        return report::refuse(&format!(
            "no decision {id} in {}",
            ctx.decisions().display()
        ));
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
    if let Err(problems) = validate_closure(&name, bytes.as_bytes(), decision, sha) {
        for p in &problems {
            eprintln!("{}", problem_line(&name, p));
        }
        eprintln!("kodare-decision: the closure would not be valid; nothing was written");
        return PROBLEMS;
    }
    match w.create(OsStr::new(&name), bytes.as_bytes()) {
        Ok(()) => {
            let what = if by.is_some() {
                "superseded"
            } else {
                "withdrawn"
            };
            println!("{id} {what} {}", w.path().join(&name).display());
            OK
        }
        Err(CreateError::Exists(_)) => report::refuse(&format!(
            "{id} was closed meanwhile ({name} exists); nothing was written"
        )),
        Err(e) => report::refuse(&e.to_string()),
    }
}
