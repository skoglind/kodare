//! `kodare-task`: Claude Code's side of the project's task list. It never starts or talks to the
//! GUI, finds the `tasks/` folder read-only and creates nothing outside it.

mod args;
mod commands;
mod report;

use std::path::PathBuf;
use std::process::ExitCode;

use args::{Command, Invocation};
use kodare_core::cli::program::Program;
use kodare_core::tasks::agents_of;
use kodare_core::tasks::model::{is_task_id, Actor};
use kodare_core::tasks::ops::Change;

/// As the app's: build/install-local.sh and build/release.sh set it.
const VERSION: &str = match option_env!("KODARE_VERSION") {
    Some(v) => v,
    None => env!("CARGO_PKG_VERSION"),
};

const PROGRAM: Program = Program {
    name: "kodare-task",
    usage: args::USAGE,
    folder: "tasks",
};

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
        Err(why) => return PROGRAM.usage_error(&why),
    };
    if let Some(id) = command.id().filter(|id| !is_task_id(id)) {
        return PROGRAM.usage_error(&format!(
            "{id} is not a task ID (TASK- and six digits, e.g. TASK-000012)"
        ));
    }
    run(dir, by, command).unwrap_or_else(|said| said)
}

fn run(dir: Option<PathBuf>, by: Actor, command: Command) -> Result<ExitCode, ExitCode> {
    let cwd = PROGRAM.cwd()?;
    // Files to validate are checked where they are: no tasks folder is looked for.
    if let Command::Validate { files } = &command {
        if !files.is_empty() {
            return Ok(ExitCode::from(commands::validate_files(&cwd, files)));
        }
    }
    let found = PROGRAM.find(cwd, dir)?;
    if command.changes() {
        PROGRAM.not_a_copy(&found.place, &found.location)?;
    }
    let owner = PROGRAM.owner(&found);
    let (rules, unusable) =
        kodare_core::settings::task_rules(found.place.config_dir(), owner.as_deref());
    for why in &unusable {
        PROGRAM.say(why);
    }
    if !unusable.is_empty() {
        PROGRAM.say("the strictest rules for the task list hold until the user has mended this.");
    }
    let ctx = commands::Ctx {
        location: found.location,
        rules,
        agents: owner.as_deref().map(agents_of).unwrap_or_default(),
    };
    let change = |c: Change, id: &str| commands::change(&ctx, id, &c, by);
    Ok(ExitCode::from(match command {
        Command::List {
            archived: true,
            json,
            ..
        } => commands::list_archived(&ctx, json),
        Command::List {
            status, all, json, ..
        } => commands::list(&ctx, status, all, json),
        Command::Next { json } => commands::next(&ctx, json),
        Command::Show { id, json } => commands::show(&ctx, &id, json),
        Command::New { draft, top } => commands::new(&ctx, &draft, top, by),
        Command::Move { id, to } => commands::move_to(&ctx, &id, &to, by),
        Command::Start { id, agent } => change(Change::Start { agent }, &id),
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
    }))
}
