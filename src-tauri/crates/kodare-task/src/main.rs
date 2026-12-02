//! `kodare-task` (T-TASK-b, D-200, DEC-000018): Claude Code's side of the project's task list — a visualisation of
//! its work in Kodare's Tasks tab. A separate binary on `kodare-core` only (as `kodare-decision`): it never starts,
//! focuses or talks to the GUI, finds the `tasks/` folder read-only ([`locate`]) and creates nothing outside it.
//!
//! Commands ([`commands`]): `list`, `next`, `show`, `new`, `start`, `review`, `giveback`, `block`, `unblock`, `done`,
//! `note`, `archive`, `delete` (the user's only: `--as user`), `validate`. Exit codes ([`report`]): 0 ok, 1 problems found or refused, 2 usage error.

mod args;
mod commands;
mod locate;
mod report;

use std::process::ExitCode;

use args::{Command, Invocation};
use kodare_core::tasks::model::is_task_id;
use kodare_core::tasks::ops::Change;

/// The version, as the app's (`KODARE_VERSION` from build/install-local.sh and build/release.sh).
const VERSION: &str = match option_env!("KODARE_VERSION") {
    Some(v) => v,
    None => env!("CARGO_PKG_VERSION"),
};

fn usage_error(why: &str) -> ExitCode {
    eprintln!("kodare-task: {}\n\n{}", report::printable(why), args::USAGE);
    ExitCode::from(report::USAGE)
}

fn main() -> ExitCode {
    let (dir, by, command) = match args::parse(std::env::args_os().skip(1)) {
        Ok(Invocation::Help) => {
            println!("{}", args::USAGE);
            return ExitCode::SUCCESS;
        }
        Ok(Invocation::Version) => {
            println!("kodare-task {VERSION}");
            return ExitCode::SUCCESS;
        }
        Ok(Invocation::Run { dir, by, command }) => (dir, by, command),
        Err(why) => return usage_error(&why),
    };
    if let Some(id) = command.id().filter(|id| !is_task_id(id)) {
        return usage_error(&format!(
            "{id} is not a task ID (TASK- and six digits, e.g. TASK-000012)"
        ));
    }
    let cwd = match std::env::current_dir() {
        Ok(c) => c,
        Err(e) => {
            eprintln!("kodare-task: the current folder cannot be read: {e}");
            return ExitCode::from(report::USAGE);
        }
    };
    // Files to validate are checked where they are: no tasks folder is looked for.
    if let Command::Validate { files } = &command {
        if !files.is_empty() {
            return ExitCode::from(commands::validate_files(&cwd, files));
        }
    }
    let env_aiws = std::env::var_os(locate::ENV_AIWS);
    let env_project = std::env::var_os(locate::ENV_PROJECT);
    let config_dir = kodare_core::paths::config_dir();
    let home = kodare_core::aiws::resolve::home();
    let location = match locate::locate(&locate::Inputs {
        dir: dir.as_deref(),
        env_aiws: env_aiws.as_deref(),
        env_project: env_project.as_deref(),
        cwd: &cwd,
        config_dir: config_dir.as_deref(),
        home: home.as_deref(),
    }) {
        Ok(l) => l,
        Err(why) => {
            eprintln!("kodare-task: {}", report::printable(&why));
            return ExitCode::from(report::USAGE);
        }
    };
    let ctx = commands::Ctx { location };
    let change = |c: Change, id: &str| commands::change(&ctx, id, &c, by);
    ExitCode::from(match command {
        Command::List {
            archived: true,
            json,
            ..
        } => commands::list_archived(&ctx, json),
        Command::List { status, json, .. } => commands::list(&ctx, status, json),
        Command::Next { json } => commands::next(&ctx, json),
        Command::Show { id, json } => commands::show(&ctx, &id, json),
        Command::New { draft, top } => commands::new(&ctx, &draft, top, by),
        Command::Start { id } => change(Change::Start, &id),
        Command::Review { id, summary } => change(Change::Review { summary }, &id),
        Command::GiveBack { id, reason } => change(Change::GiveBack { reason }, &id),
        Command::Block { id, reason } => change(Change::Block { reason }, &id),
        Command::Unblock { id } => change(Change::Unblock, &id),
        Command::Done { id, summary } => change(Change::Done { summary }, &id),
        Command::Note { id, text } => change(Change::Note { text }, &id),
        Command::Archive { id } => commands::archive(&ctx, &id),
        Command::Delete { id } => commands::delete(&ctx, &id, by),
        Command::Validate { .. } => commands::validate(&ctx),
        Command::Init { state, note } => commands::init(&ctx, state, note.as_deref()),
    })
}
