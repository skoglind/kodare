//! `new <draft>|-`: creates a decision from Claude's draft (§10). The CLI assigns `id` (the next free ID: the highest
//! `DEC-NNNNNN` among every name in the folder and its archive, plus one) and `created_at` (now, UTC), keeping every byte of the draft
//! ([`crate::draft`]); validates the result with the one validator; and creates it exclusively through the write gate,
//! which it holds until the file exists. A taken name (another `new`, a file written by hand) moves on to the next ID,
//! at most `kodare_core::decisions::new::TRIES` times. An invalid draft creates nothing.

use std::time::SystemTime;

pub use kodare_core::decisions::new::OWNED;
use kodare_core::decisions::new::{build, create, id_of, NewError, MAX_NUMBER};
use kodare_core::decisions::status::rfc3339_utc;
use kodare_core::decisions::validate::Problem;

use crate::args::Input;
use crate::draft::{self, Draft};
use crate::folder::Ctx;
use crate::report::{self, problem_line, OK, PROBLEMS};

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
    match create(&w, &d) {
        Ok((id, path)) => {
            println!("{id} {}", path.display());
            OK
        }
        Err(NewError::Problems(problems)) => print_problems(&shown, &problems),
        Err(NewError::Refused(why)) => report::refuse(&why),
    }
}
