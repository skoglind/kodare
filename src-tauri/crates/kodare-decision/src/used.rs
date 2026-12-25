//! `used`: Claude's mark that it has acted on the active answer, one per decision and final. It
//! names the answer by its file's hash, so a later correction is not covered. Kodare, never this
//! command, archives the decision.

use std::time::SystemTime;

use kodare_core::decisions::emit::emit_used;
use kodare_core::decisions::model::{file_name, FileKind, UsedMark, SCHEMA_VERSION};
use kodare_core::decisions::status::{DecisionState, Status, VersionStatus};
use kodare_core::decisions::validate::validate_used;
use kodare_core::time::rfc3339_utc;

use crate::folder::Ctx;
use crate::report;

/// None: it can be marked.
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
            "{} was closed without an answer; Kodare archives it after {} days",
            d.id,
            kodare_core::settings::ARCHIVE_DAYS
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
    report::write_record(
        &w,
        &name,
        &bytes,
        validate_used(&name, bytes.as_bytes(), decision, sha),
        (id, "mark", "marked used"),
        &format!("{id} used (answer v{})", active.0),
    )
}
