//! `new`: creates a decision from Claude's draft; an invalid draft creates nothing.

use std::time::SystemTime;

use kodare_core::decisions::draft::Draft;
pub use kodare_core::decisions::new::OWNED;
use kodare_core::decisions::new::{build, create, id_of, NewError, MAX_NUMBER};
use kodare_core::records::check::Problem;
use kodare_core::records::yaml::MAX_BYTES;
use kodare_core::time::rfc3339_utc;

use crate::args::Input;
use crate::folder::Ctx;
use crate::report::{self, problem_line, OK};

/// As `new` would see them, for `validate <draft>`; empty when `new` would accept it.
pub fn check_draft(input: &Input, shown: &str) -> Vec<String> {
    let bytes = match input.read(MAX_BYTES) {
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
    crate::PROGRAM.refuse_file(
        shown,
        problems,
        "the draft is not a valid decision; nothing was created",
    )
}

pub fn run(ctx: &Ctx, input: &Input) -> u8 {
    let shown = input.shown();
    let bytes = match input.read(MAX_BYTES) {
        Ok(b) => b,
        Err(why) => return report::refuse(&why),
    };
    let d = match Draft::parse(bytes, OWNED, "the draft") {
        Ok(d) => d,
        Err(problems) => return print_problems(&shown, &problems),
    };
    // Held until the file exists: the AI workspace's lock and the folder's descriptor.
    let w = match ctx.gate() {
        Ok(w) => w,
        Err(why) => return report::refuse(&why),
    };
    match create(&w, &d) {
        Ok((id, path)) => {
            println!("{id} {}", report::printable(&path.display().to_string()));
            OK
        }
        Err(NewError::Problems(problems)) => print_problems(&shown, &problems),
        Err(NewError::Refused(why)) => report::refuse(&why),
    }
}
