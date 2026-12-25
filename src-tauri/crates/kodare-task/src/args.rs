//! The command line, parsed by hand. Anything unknown, missing or extra is a usage error: nothing
//! is read or written.

use std::ffi::{OsStr, OsString};
use std::path::PathBuf;

pub use kodare_core::cli::args::Input;
use kodare_core::cli::args::{input, positionals, scan, text, Flags, Scan};

use kodare_core::tasks::model::{is_task_id, Actor, Status};
use kodare_core::tasks::ops::Place;

pub const USAGE: &str = "\
usage: kodare-task [--dir <path>] <command> [<args>]

The agent's side of the project's task list (Kodare's Tasks tab shows it live). One Markdown file per task in the
AI workspace's tasks/ folder; the order of the backlog is the user's. The rules are tasks/README.md.

commands:
  list [--status <s>] [--all] [--json]   by default the counts and the top 20 of the backlog (what is in progress,
                                         blocked and in review is shown in full); --all: every task, grouped by
                                         status; --status <s>: that status only (s: todo, in_progress, in_review,
                                         blocked, done)
  list --archived [--json]               the archived tasks (tasks/archive/), newest first
  next [--json]                          the top todo task: the next one to take (changes nothing)
  show <id> [--json]                     one task: its fields, description, done-when list and log (also an
                                         archived one, marked archived)
  new <draft>|- [--top]                  create a task from a draft (front matter: title, and optionally labels,
                                         refs, assignee; body: ## Description, ## Done when); at the bottom of the
                                         backlog, or the top with --top; prints its ID and path
  move <id> --top                        change the task's place in the backlog, logged; refused unless the user lets
       | --before <id> | --after <id>    the agent reorder it
  start <id> [--agent <worktree>]        todo -> in_progress (refused when you have as many tasks in progress as the
                                         user allows: one, unless set otherwise). The main session and each parallel
                                         agent have that limit for themselves: with 3 per agent and 5 at work, up to
                                         15 at the same time. --agent: the parallel agent that does the task, by the
                                         folder name of the Git worktree it works in; without it the main session
  review <id> --summary <text>           in_progress -> in_review, the summary logged
  giveback <id> --reason <text>          in_progress -> todo, the reason logged
  block <id> --reason <text>             todo / in_progress / in_review -> blocked, with the reason
  unblock <id>                           blocked -> the status before
  done <id> [--summary <text>]           -> done (it leaves the backlog)
  note <id> <text>                       add a line to the task's log
  archive <id>                           move a done task to tasks/archive/<year>/ (Kodare also does this by itself
                                         after 30 days)
  delete <id> --as user                  the user's: remove a task for good (its ID is never used again); an
                                         agent does not delete tasks
  init [<state>] [--note <text>]         the AI workspace's initialization status (without a state: show it);
                                         state: running, waiting (for decisions), completed, failed — written only
                                         after Kodare delivered the initialization
  validate [<file>...]                   check files (without arguments: the whole tasks folder); a file not named
                                         TASK-NNNNNN.md, backlog.yaml or deleted.yaml is checked as a draft for new

examples:
  kodare-task next
  kodare-task start TASK-000012
  kodare-task review TASK-000012 --summary \"PATH order kept; tests: vitest green\"
  kodare-task new draft.md               # or `-` for standard input

options:
  --as <who>     who acts: claude (the default: whichever agent it is) or user; logged
  --dir <path>   the tasks folder to use; otherwise that of the AI workspace of the project $KODARE_PROJECT names
                 (set in Kodare's terminals), otherwise $KODARE_AIWS/tasks, otherwise the tasks folder of the AI
                 workspace of the nearest Kodare project above the current folder
  --help         this text
  --version      the version

Refused with the reason: what the user's settings do not let the agent do (tasks in progress per agent, changing a
task in review, reordering the backlog; Kodare's Settings, for all projects or this one).

The command never starts Kodare; only new creates a missing tasks folder. Every change is logged in the task's file;
archive moves the file unchanged; archived tasks are read-only.

exit status: 0 ok, 1 problems found or refused, 2 usage error";

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Command {
    List {
        status: Option<Status>,
        archived: bool,
        /// Every task, not the counts and the top 20.
        all: bool,
        json: bool,
    },
    Next {
        json: bool,
    },
    Show {
        id: String,
        json: bool,
    },
    New {
        draft: Input,
        top: bool,
    },
    Move {
        id: String,
        to: Place,
    },
    Start {
        id: String,
        /// The parallel agent that does it.
        agent: Option<String>,
    },
    Review {
        id: String,
        summary: String,
    },
    GiveBack {
        id: String,
        reason: String,
    },
    Block {
        id: String,
        reason: String,
    },
    Unblock {
        id: String,
    },
    Done {
        id: String,
        summary: Option<String>,
    },
    Note {
        id: String,
        text: String,
    },
    Archive {
        id: String,
    },
    Delete {
        id: String,
    },
    Validate {
        files: Vec<PathBuf>,
    },
    Init {
        state: Option<kodare_core::aiws::init_status::State>,
        note: Option<String>,
    },
}

impl Command {
    /// Something in the folder.
    pub fn changes(&self) -> bool {
        !matches!(
            self,
            Command::List { .. }
                | Command::Next { .. }
                | Command::Show { .. }
                | Command::Validate { .. }
        )
    }

    /// That the command names, if any.
    pub fn id(&self) -> Option<&str> {
        match self {
            Command::Show { id, .. }
            | Command::Move { id, .. }
            | Command::Start { id, .. }
            | Command::Review { id, .. }
            | Command::GiveBack { id, .. }
            | Command::Block { id, .. }
            | Command::Unblock { id }
            | Command::Done { id, .. }
            | Command::Note { id, .. }
            | Command::Archive { id }
            | Command::Delete { id } => Some(id),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Invocation {
    Help,
    Version,
    Run {
        dir: Option<PathBuf>,
        by: Actor,
        command: Command,
    },
}

const VALUED: &[&str] = &[
    "--dir",
    "--status",
    "--summary",
    "--reason",
    "--as",
    "--agent",
    "--note",
    "--before",
    "--after",
];
const SWITCHES: &[&str] = &["--json", "--top", "--archived", "--all"];

/// Without the program name. `Err` is the reason for a usage error.
pub fn parse<I>(args: I) -> Result<Invocation, String>
where
    I: IntoIterator,
    I::Item: Into<OsString>,
{
    let scanned = match scan(args, VALUED, SWITCHES)? {
        Scan::Help => return Ok(Invocation::Help),
        Scan::Version => return Ok(Invocation::Version),
        Scan::Args(scanned) => scanned,
    };
    let dir = scanned.dir;
    let mut flags = scanned.flags;
    let by = match flags.value("--as")?.as_deref() {
        None => Actor::Claude,
        Some(who) => {
            Actor::parse(who).ok_or_else(|| format!("--as takes claude or user, not {who}"))?
        }
    };
    let mut words = scanned.words.into_iter();
    let Some(name) = words.next() else {
        return Err("no command given".into());
    };
    let rest: Vec<OsString> = words.collect();
    let command = command(&name, rest, flags)?;
    if by == Actor::User && matches!(command, Command::Start { agent: Some(_), .. }) {
        return Err("--agent is a parallel agent, not the user".into());
    }
    Ok(Invocation::Run { dir, by, command })
}

fn command(name: &OsStr, rest: Vec<OsString>, mut flags: Flags) -> Result<Command, String> {
    let name = name
        .to_str()
        .ok_or_else(|| format!("unknown command {}", name.to_string_lossy()))?;
    let id = |rest: &[OsString]| text(&rest[0], "the ID");
    let command = match name {
        "list" => {
            positionals(name, &rest, 0)?;
            let status = match flags.value("--status")? {
                None => None,
                Some(s) => Some(Status::parse(&s).ok_or_else(|| {
                    format!("--status takes todo, in_progress, in_review, blocked or done, not {s}")
                })?),
            };
            let archived = flags.switch("--archived");
            if archived && status.is_some() {
                return Err("list takes --status or --archived, not both".into());
            }
            let all = flags.switch("--all");
            if all && (archived || status.is_some()) {
                return Err("list takes --all alone".into());
            }
            Command::List {
                status,
                archived,
                all,
                json: flags.switch("--json"),
            }
        }
        "init" => {
            if rest.len() > 1 {
                return Err("init takes at most one state".into());
            }
            let state = match rest.first() {
                None => None,
                Some(s) => {
                    let s = text(s, "the state")?;
                    Some(
                        kodare_core::aiws::init_status::State::parse(&s).ok_or_else(|| {
                            format!("init takes running, waiting, completed or failed, not {s}")
                        })?,
                    )
                }
            };
            let note = flags.value("--note")?;
            if note.is_some() && state.is_none() {
                return Err("init --note needs a state".into());
            }
            Command::Init { state, note }
        }
        "next" => {
            positionals(name, &rest, 0)?;
            Command::Next {
                json: flags.switch("--json"),
            }
        }
        "show" => {
            positionals(name, &rest, 1)?;
            Command::Show {
                id: id(&rest)?,
                json: flags.switch("--json"),
            }
        }
        "new" => {
            positionals(name, &rest, 1)?;
            Command::New {
                draft: input(&rest[0]),
                top: flags.switch("--top"),
            }
        }
        "move" => {
            positionals(name, &rest, 1)?;
            let to = match (
                flags.switch("--top"),
                flags.value("--before")?,
                flags.value("--after")?,
            ) {
                (true, None, None) => Place::Top,
                (false, Some(other), None) if is_task_id(&other) => Place::Before(other),
                (false, None, Some(other)) if is_task_id(&other) => Place::After(other),
                _ => return Err("move takes one of --top, --before <id> and --after <id>".into()),
            };
            Command::Move { id: id(&rest)?, to }
        }
        "start" => {
            positionals(name, &rest, 1)?;
            Command::Start {
                id: id(&rest)?,
                agent: flags.value("--agent")?,
            }
        }
        "review" => {
            positionals(name, &rest, 1)?;
            Command::Review {
                id: id(&rest)?,
                summary: flags.required("--summary", name)?,
            }
        }
        "giveback" => {
            positionals(name, &rest, 1)?;
            Command::GiveBack {
                id: id(&rest)?,
                reason: flags.required("--reason", name)?,
            }
        }
        "block" => {
            positionals(name, &rest, 1)?;
            Command::Block {
                id: id(&rest)?,
                reason: flags.required("--reason", name)?,
            }
        }
        "unblock" => {
            positionals(name, &rest, 1)?;
            Command::Unblock { id: id(&rest)? }
        }
        "done" => {
            positionals(name, &rest, 1)?;
            Command::Done {
                id: id(&rest)?,
                summary: flags.value("--summary")?,
            }
        }
        "note" => {
            positionals(name, &rest, 2)?;
            Command::Note {
                id: id(&rest)?,
                text: text(&rest[1], "the note")?,
            }
        }
        "archive" => {
            positionals(name, &rest, 1)?;
            Command::Archive { id: id(&rest)? }
        }
        "delete" => {
            positionals(name, &rest, 1)?;
            Command::Delete { id: id(&rest)? }
        }
        "validate" => Command::Validate {
            files: rest.iter().map(PathBuf::from).collect(),
        },
        other => return Err(format!("unknown command {other}")),
    };
    flags.done(name)?;
    Ok(command)
}
