//! `kodare-decision`: Claude Code's side of the decision protocol. It never starts or talks to the
//! GUI, finds the `decisions/` folder read-only and creates no `.kodare/`.

mod answer;
mod args;
mod close;
mod folder;
mod list;
mod new;
mod provenance;
mod report;
mod show;
mod used;
mod validate;
mod wait;

use std::path::PathBuf;
use std::process::ExitCode;

use args::{Command, Invocation};
use kodare_core::cli::program::{Found, Program};
use kodare_core::decisions::model::is_decision_id;

/// As the app's: build/install-local.sh and build/release.sh set it.
const VERSION: &str = match option_env!("KODARE_VERSION") {
    Some(v) => v,
    None => env!("CARGO_PKG_VERSION"),
};

const PROGRAM: Program = Program {
    name: "kodare-decision",
    usage: args::USAGE,
    folder: "decisions",
};

fn main() -> ExitCode {
    let (dir, command) = match args::parse(std::env::args_os().skip(1)) {
        Ok(Invocation::Help) => {
            println!("{}", args::USAGE);
            return ExitCode::SUCCESS;
        }
        Ok(Invocation::Version) => {
            println!("kodare-decision {VERSION}");
            return ExitCode::SUCCESS;
        }
        Ok(Invocation::Run { dir, command }) => (dir, command),
        Err(why) => return PROGRAM.usage_error(&why),
    };
    if let Err(why) = check_ids(&command) {
        return PROGRAM.usage_error(&why);
    }
    run(dir, &command).unwrap_or_else(|said| said)
}

fn run(dir: Option<PathBuf>, command: &Command) -> Result<ExitCode, ExitCode> {
    let cwd = PROGRAM.cwd()?;
    // Files to validate are checked where they are: no decisions folder is looked for.
    if let Command::Validate { files } = command {
        if !files.is_empty() {
            return Ok(ExitCode::from(validate::run_files(&cwd, files)));
        }
    }
    let Found { place, location } = PROGRAM.find(cwd, dir)?;
    if command.changes() {
        PROGRAM.not_a_copy(&place, &location)?;
    }
    let ctx = folder::Ctx { location, place };
    Ok(ExitCode::from(match command {
        Command::List {
            pending,
            archived,
            json,
        } => list::run(&ctx, *pending, *archived, *json),
        Command::Show { id, json } => show::run(&ctx, id, *json),
        Command::Validate { .. } => validate::run(&ctx),
        Command::New { draft } => new::run(&ctx, draft),
        Command::Answer { id, input } => answer::run(&ctx, id, input),
        Command::Withdraw { id, reason } => close::run(&ctx, id, None, reason.as_deref()),
        Command::Supersede { id, by, reason } => close::run(&ctx, id, Some(by), reason.as_deref()),
        Command::Used { id, note } => used::run(&ctx, id, note.as_deref()),
        Command::Wait { id, timeout, json } => wait::run(&ctx, id, *timeout, *json),
    }))
}

/// Otherwise a usage error.
fn check_ids(command: &Command) -> Result<(), String> {
    let ids: Vec<&str> = match command {
        Command::Show { id, .. }
        | Command::Answer { id, .. }
        | Command::Withdraw { id, .. }
        | Command::Used { id, .. }
        | Command::Wait { id, .. } => {
            vec![id]
        }
        Command::Supersede { id, by, .. } => vec![id, by],
        _ => vec![],
    };
    match ids.into_iter().find(|id| !is_decision_id(id)) {
        Some(bad) => Err(format!(
            "{bad} is not a decision ID (DEC- and six digits, e.g. DEC-000012)"
        )),
        None => Ok(()),
    }
}
