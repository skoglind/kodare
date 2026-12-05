//! `kodare-decision` (T-DEC-02, J7, REQ-DEC-11): Claude Code's side of Kodare's decision protocol
//! (`.kodare/workspace/project/decision-protocol.md` §10). A separate binary on `kodare-core` only: it never starts,
//! focuses or talks to the GUI, finds the `decisions/` folder read-only ([`locate`]) and creates no `.kodare/`.
//!
//! The command line and the folder discovery are T-DEC-02's; the commands are T-M6-05's: `list` ([`list`]), `show`
//! ([`show`]), `validate` ([`validate`]), `new` ([`new`]), `withdraw` / `supersede` ([`close`]), `answer` — a
//! proposal only, D-165 — ([`propose`]) and `used` ([`used`], T-INV-50: the mark that lets Kodare archive the
//! decision) and `wait` ([`wait`], T-DEC-07: until the user has answered). Exit codes ([`report`]): 0 ok, 1 problems
//! found or refused, 2 usage error, 3 `wait` timed out.

mod args;
mod close;
mod draft;
mod folder;
mod list;
mod locate;
mod new;
mod propose;
mod provenance;
mod report;
mod show;
mod used;
mod validate;
mod wait;

use std::process::ExitCode;

use args::{Command, Invocation};
use kodare_core::decisions::model::is_decision_id;

/// The version, as the app's (`KODARE_VERSION` from build/install-local.sh and build/release.sh; T-UI-03, D-153).
const VERSION: &str = match option_env!("KODARE_VERSION") {
    Some(v) => v,
    None => env!("CARGO_PKG_VERSION"),
};

const USAGE_ERROR: u8 = report::USAGE;

fn main() -> ExitCode {
    let invocation = match args::parse(std::env::args_os().skip(1)) {
        Ok(i) => i,
        Err(why) => {
            eprintln!("kodare-decision: {why}\n\n{}", args::USAGE);
            return ExitCode::from(USAGE_ERROR);
        }
    };
    let (dir, command) = match invocation {
        Invocation::Help => {
            println!("{}", args::USAGE);
            return ExitCode::SUCCESS;
        }
        Invocation::Version => {
            println!("kodare-decision {VERSION}");
            return ExitCode::SUCCESS;
        }
        Invocation::Run { dir, command } => (dir, command),
    };
    if let Err(why) = check_ids(&command) {
        eprintln!("kodare-decision: {why}\n\n{}", args::USAGE);
        return ExitCode::from(USAGE_ERROR);
    }
    let cwd = match std::env::current_dir() {
        Ok(c) => c,
        Err(e) => {
            eprintln!("kodare-decision: the current folder cannot be read: {e}");
            return ExitCode::from(USAGE_ERROR);
        }
    };
    // Files to validate are checked where they are: no decisions folder is looked for.
    if let Command::Validate { files } = &command {
        if !files.is_empty() {
            return report::exit(validate::run_files(&cwd, files));
        }
    }
    let env_aiws = std::env::var_os(locate::ENV_AIWS);
    let env_project = std::env::var_os(locate::ENV_PROJECT);
    let config_dir = kodare_core::paths::config_dir();
    let home = kodare_core::aiws::resolve::home();
    let found = locate::locate(&locate::Inputs {
        dir: dir.as_deref(),
        env_aiws: env_aiws.as_deref(),
        env_project: env_project.as_deref(),
        cwd: &cwd,
        config_dir: config_dir.as_deref(),
        home: home.as_deref(),
    });
    let location = match found {
        Ok(l) => l,
        Err(why) => {
            eprintln!("kodare-decision: {why}");
            return ExitCode::from(USAGE_ERROR);
        }
    };
    let ctx = folder::Ctx {
        location,
        cwd,
        config_dir,
        home,
    };
    report::exit(match &command {
        Command::List {
            pending,
            archived,
            json,
        } => list::run(&ctx, *pending, *archived, *json),
        Command::Show { id, json } => show::run(&ctx, id, *json),
        Command::Validate { .. } => validate::run(&ctx),
        Command::New { draft } => new::run(&ctx, draft),
        Command::Withdraw { id, reason } => close::run(&ctx, id, None, reason.as_deref()),
        Command::Supersede { id, by, reason } => close::run(&ctx, id, Some(by), reason.as_deref()),
        Command::Answer { id, answer } => propose::run(&ctx, id, answer),
        Command::Used { id, note } => used::run(&ctx, id, note.as_deref()),
        Command::Wait { id, timeout, json } => wait::run(&ctx, id, *timeout, *json),
    })
}

/// Decision IDs in the arguments must be `DEC-NNNNNN` (a usage error otherwise).
fn check_ids(command: &Command) -> Result<(), String> {
    let ids: Vec<&str> = match command {
        Command::Show { id, .. }
        | Command::Withdraw { id, .. }
        | Command::Answer { id, .. }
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
