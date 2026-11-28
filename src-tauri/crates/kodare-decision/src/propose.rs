//! `answer <id> <file>|-`: Claude's proposed answer in auto mode (§7, D-165, D-166) — never the answer file. The
//! input holds `answers` (and optionally `rationale`); the CLI adds `schema_version`, `decision_id`,
//! `decision_sha256` and `proposed_at`, validates the result as a proposal against the decision, checks that the
//! decision is eligible at the project's auto level (read-only from Kodare's config, [`kodare_core::decisions::auto`])
//! and creates `DEC-NNNNNN.proposed.yaml` exclusively. At level `off` it refuses before reading anything else.
//! Kodare turns the proposal into the answer after its countdown, unless the user steps in.

use std::ffi::OsStr;
use std::time::SystemTime;

use kodare_core::decisions::auto::{self, AutoLevel};
use kodare_core::decisions::create::CreateError;
use kodare_core::decisions::model::{file_name, FileKind, SCHEMA_VERSION};
use kodare_core::decisions::status::rfc3339_utc;
use kodare_core::decisions::validate::validate_proposal;

use crate::args::Input;
use crate::draft::{self, Draft};
use crate::folder::Ctx;
use crate::report::{self, problem_line, OK, PROBLEMS};

/// The fields the CLI sets; the input must not have them.
const OWNED: &[&str] = &[
    "schema_version",
    "decision_id",
    "decision_sha256",
    "proposed_at",
];

pub fn run(ctx: &Ctx, id: &str, input: &Input) -> u8 {
    let auto = ctx.auto();
    if auto.setting.level == AutoLevel::Off {
        let why = match &auto.note {
            Some(note) => format!(
                "auto mode is off ({note}); nothing was written — only the user answers, in Kodare's Decision Inbox"
            ),
            None => "auto mode is off for this project; nothing was written — only the user answers, in Kodare's \
                     Decision Inbox (the level is set in Kodare, Settings › Project)"
                .to_owned(),
        };
        return report::refuse(&why);
    }
    let shown = match input {
        Input::Stdin => "<stdin>".to_owned(),
        Input::File(p) => p.display().to_string(),
    };
    let bytes = match draft::read(input) {
        Ok(b) => b,
        Err(why) => return report::refuse(&why),
    };
    let d = match Draft::parse(bytes, OWNED, "the proposal") {
        Ok(d) => d,
        Err(problems) => {
            for p in &problems {
                eprintln!("{}", problem_line(&shown, p));
            }
            return report::refuse("the proposal is not valid; nothing was written");
        }
    };
    let w = match ctx.gate() {
        Ok(w) => w,
        Err(why) => return report::refuse(&why),
    };
    let inbox = match ctx.derive() {
        Ok(i) => i,
        Err(why) => return report::refuse(&why),
    };
    let Some(state) = inbox.decision(id) else {
        return report::refuse(&format!(
            "no decision {id} in {}",
            ctx.decisions().display()
        ));
    };
    if let Err(why) = auto::eligible(auto.setting.level, state) {
        return report::refuse(&format!("{why}; nothing was written"));
    }
    let (Some(decision), Some(sha)) = (&state.decision, &state.sha256) else {
        return report::refuse(&format!("{id} has no valid decision file"));
    };
    let (bytes, shift) = d.with(&[
        ("schema_version", SCHEMA_VERSION.to_string()),
        ("decision_id", id.to_owned()),
        ("decision_sha256", draft::quoted(sha)),
        (
            "proposed_at",
            draft::quoted(&rfc3339_utc(SystemTime::now())),
        ),
    ]);
    let name = file_name(id, &FileKind::Proposed);
    if let Err(problems) = validate_proposal(&name, &bytes, decision, sha) {
        for p in draft::unshift(problems, shift) {
            eprintln!("{}", problem_line(&shown, &p));
        }
        eprintln!(
            "kodare-decision: the proposal is not a valid answer to {id}; nothing was written"
        );
        return PROBLEMS;
    }
    match w.create(OsStr::new(&name), &bytes) {
        Ok(()) => {
            println!("{id} {}", w.path().join(&name).display());
            OK
        }
        Err(CreateError::Exists(_)) => report::refuse(&format!(
            "{id} has a proposal already ({name}); there is one proposal per decision and it is final"
        )),
        Err(e) => report::refuse(&e.to_string()),
    }
}
