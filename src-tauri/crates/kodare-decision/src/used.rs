//! `used <id> [--note <text>]` (T-INV-50, decision protocol §6a, DEC-000014 `archive`): Claude's mark that it has
//! acted on the decision's **active** answer — `DEC-NNNNNN.used.yaml`, created exclusively through the write gate
//! (one per decision, final). It names the answer by its file's hash, so a correction made afterwards is not covered:
//! the decision then stays in the folder until its age moves it. Kodare, never this command, moves a decision with a
//! current mark into `decisions/archive/`. A decision without an active answer (pending, withdrawn or superseded
//! while pending, invalid) is refused, as is an archived one.

use std::ffi::OsStr;
use std::time::SystemTime;

use kodare_core::decisions::create::CreateError;
use kodare_core::decisions::model::{file_name, FileKind, UsedMark, SCHEMA_VERSION};
use kodare_core::decisions::status::{rfc3339_utc, DecisionState, Status, VersionStatus};
use kodare_core::decisions::validate::validate_used;
use kodare_core::decisions::yaml::emit_used;

use crate::folder::Ctx;
use crate::report::{self, problem_line, OK, PROBLEMS};

/// Why `d` cannot be marked used, if it cannot.
fn not_usable(d: &DecisionState) -> Option<String> {
    if let Some(u) = &d.used {
        return Some(format!(
            "{} is marked used already ({}); the mark is final",
            d.id, u.file
        ));
    }
    match d.status {
        Status::Invalid => Some(format!(
            "{} is invalid (run kodare-decision validate); only a decision with an active answer can be marked used",
            d.id
        )),
        Status::Pending => Some(format!(
            "{} is not answered yet; there is nothing to act on",
            d.id
        )),
        _ if d.active_version.is_none() => Some(format!(
            "{} was closed without an answer; Kodare archives it after the number of days set in Kodare",
            d.id
        )),
        _ => None,
    }
}

pub fn run(ctx: &Ctx, id: &str, note: Option<&str>) -> u8 {
    let w = match ctx.gate() {
        Ok(w) => w,
        Err(why) => return report::refuse(&why),
    };
    let inbox = match ctx.derive() {
        Ok(i) => i,
        Err(why) => return report::refuse(&why),
    };
    let Some(d) = inbox.decision(id).filter(|d| d.file.is_some()) else {
        return report::refuse(&ctx.no_decision(&inbox, id));
    };
    if let Some(why) = not_usable(d) {
        return report::refuse(&format!("{why}; nothing was written"));
    }
    let (Some(decision), Some(sha)) = (&d.decision, &d.sha256) else {
        return report::refuse(&format!("{id} has no valid decision file"));
    };
    let Some(active) = d
        .answers
        .iter()
        .find(|a| a.state == VersionStatus::Active)
        .and_then(|a| Some((a.version, a.sha256.clone()?)))
    else {
        return report::refuse(&format!("{id} has no readable active answer"));
    };
    let mark = UsedMark {
        schema_version: SCHEMA_VERSION,
        decision_id: id.to_owned(),
        decision_sha256: sha.clone(),
        answer_sha256: active.1,
        used_at: rfc3339_utc(SystemTime::now()),
        note: note.map(str::to_owned),
    };
    let bytes = emit_used(&mark);
    let name = file_name(id, &FileKind::Used);
    if let Err(problems) = validate_used(&name, bytes.as_bytes(), decision, sha) {
        for p in &problems {
            eprintln!("{}", problem_line(&name, p));
        }
        eprintln!("kodare-decision: the mark would not be valid; nothing was written");
        return PROBLEMS;
    }
    match w.create(OsStr::new(&name), bytes.as_bytes()) {
        Ok(()) => {
            println!(
                "{id} used (answer v{}) {}",
                active.0,
                w.path().join(&name).display()
            );
            OK
        }
        Err(CreateError::Exists(_)) => report::refuse(&format!(
            "{id} was marked used meanwhile ({name} exists); nothing was written"
        )),
        Err(e) => report::refuse(&e.to_string()),
    }
}
