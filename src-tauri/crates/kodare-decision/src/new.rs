//! `new <draft>|-`: creates a decision from Claude's draft (§10). The CLI assigns `id` (the next free ID: the highest
//! `DEC-NNNNNN` among every name in the folder, plus one) and `created_at` (now, UTC), keeping every byte of the draft
//! ([`crate::draft`]); validates the result with the one validator; and creates it exclusively through the write gate,
//! which it holds until the file exists. A taken name (another `new`, a file written by hand) moves on to the next ID,
//! at most [`TRIES`] times. An invalid draft creates nothing.

use std::time::SystemTime;

use kodare_core::decisions::create::CreateError;
use kodare_core::decisions::gate::Writable;
use kodare_core::decisions::model::{file_name, FileKind};
use kodare_core::decisions::status::rfc3339_utc;
use kodare_core::decisions::validate::{validate_decision, Problem};

use crate::args::Input;
use crate::draft::{self, Draft};
use crate::folder::Ctx;
use crate::report::{self, problem_line, OK, PROBLEMS};

/// How many IDs `new` tries before it gives up.
pub const TRIES: u32 = 100;
/// The fields the CLI sets; a draft must not have them.
pub const OWNED: &[&str] = &["id", "created_at"];
/// The highest decision number.
const MAX_NUMBER: u32 = 999_999;

fn id_of(n: u32) -> String {
    format!("DEC-{n:06}")
}

/// The draft with `id` and `created_at` set, validated as the decision file of `id`.
fn build(d: &Draft, id: &str, created_at: &str) -> Result<Vec<u8>, Vec<Problem>> {
    let (bytes, shift) = d.with(&[
        ("id", id.to_owned()),
        ("created_at", draft::quoted(created_at)),
    ]);
    let name = file_name(id, &FileKind::Decision);
    match validate_decision(&name, &bytes) {
        Ok(_) => Ok(bytes),
        Err(problems) => Err(draft::unshift(problems, shift)),
    }
}

/// The problems of a draft as `new` would see them (for `validate <draft>`); empty when `new` would accept it.
pub fn check_draft(input: &Input, shown: &str) -> Vec<String> {
    let bytes = match draft::read(input) {
        Ok(b) => b,
        Err(why) => return vec![format!("{shown}: {why}")],
    };
    let problems = match Draft::parse(bytes, OWNED, "the draft") {
        Ok(d) => match build(&d, &id_of(MAX_NUMBER), &rfc3339_utc(SystemTime::now())) {
            Ok(_) => return Vec::new(),
            Err(p) => p,
        },
        Err(p) => p,
    };
    problems.iter().map(|p| problem_line(shown, p)).collect()
}

fn print_problems(shown: &str, problems: &[Problem]) -> u8 {
    for p in problems {
        eprintln!("{}", problem_line(shown, p));
    }
    eprintln!("kodare-decision: the draft is not a valid decision; nothing was created");
    PROBLEMS
}

/// The highest decision number among the names in the folder (every `DEC-NNNNNN…` name, valid or not).
fn highest(w: &Writable) -> Result<u32, String> {
    let entries = std::fs::read_dir(w.path()).map_err(|e| {
        format!(
            "the decisions folder {} cannot be listed: {e}",
            w.path().display()
        )
    })?;
    let mut max = 0;
    for entry in entries.flatten() {
        let name = entry.file_name();
        let Some(digits) = name
            .to_str()
            .and_then(|n| n.strip_prefix("DEC-"))
            .and_then(|n| n.get(..6))
        else {
            continue;
        };
        if digits.bytes().all(|b| b.is_ascii_digit()) {
            max = max.max(digits.parse::<u32>().unwrap_or(0));
        }
    }
    Ok(max)
}

pub fn run(ctx: &Ctx, input: &Input) -> u8 {
    let shown = match input {
        Input::Stdin => "<stdin>".to_owned(),
        Input::File(p) => p.display().to_string(),
    };
    let bytes = match draft::read(input) {
        Ok(b) => b,
        Err(why) => return report::refuse(&why),
    };
    let d = match Draft::parse(bytes, OWNED, "the draft") {
        Ok(d) => d,
        Err(problems) => return print_problems(&shown, &problems),
    };
    // Held until the file exists: the AI workspace's lock (shared) and the folder's descriptor.
    let w = match ctx.gate() {
        Ok(w) => w,
        Err(why) => return report::refuse(&why),
    };
    let mut tried = 0u32;
    for _ in 0..TRIES {
        let next = match highest(&w) {
            Ok(h) => h.max(tried) + 1,
            Err(why) => return report::refuse(&why),
        };
        if next > MAX_NUMBER {
            return report::refuse(
                "every decision ID up to DEC-999999 is taken; nothing was created",
            );
        }
        tried = next;
        let id = id_of(next);
        let bytes = match build(&d, &id, &rfc3339_utc(SystemTime::now())) {
            Ok(b) => b,
            Err(problems) => return print_problems(&shown, &problems),
        };
        let name = file_name(&id, &FileKind::Decision);
        match w.create(name.as_ref(), &bytes) {
            Ok(()) => {
                println!("{id} {}", w.path().join(&name).display());
                return OK;
            }
            Err(CreateError::Exists(_)) => continue,
            Err(e) => return report::refuse(&e.to_string()),
        }
    }
    report::refuse(&format!(
        "no free decision ID after {TRIES} tries (other files keep appearing); nothing was created"
    ))
}
