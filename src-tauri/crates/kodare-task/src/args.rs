//! The command line, parsed by hand (D-169, as `kodare-decision`'s): a command and its arguments, and `--dir <path>`
//! anywhere. Anything else — an unknown command, an unknown flag, a missing or extra argument — is a usage error: exit
//! 2 with the usage on stderr, nothing read or written.

use std::ffi::{OsStr, OsString};
use std::path::PathBuf;

use kodare_core::tasks::model::{Actor, Status};

pub const USAGE: &str = "\
usage: kodare-task [--dir <path>] <command> [<args>]

Claude Code's side of the project's task list (Kodare's Tasks tab shows it live). One Markdown file per task in the
AI workspace's tasks/ folder; the order of the backlog is the user's. The rules are tasks/README.md.

commands:
  list [--status <s>] [--json]           the backlog in order, grouped by status (s: todo, in_progress, in_review,
                                         blocked, done)
  list --archived [--json]               the archived tasks (tasks/archive/), newest first
  next [--json]                          the top todo task: the next one to take (changes nothing)
  show <id> [--json]                     one task: its fields, description, done-when list and log (also an
                                         archived one, marked archived)
  new <draft>|- [--top]                  create a task from a draft (front matter: title, and optionally labels,
                                         refs, assignee; body: ## Description, ## Done when); at the bottom of the
                                         backlog, or the top with --top; prints its ID and path
  start <id>                             todo -> in_progress (refused while you have another task in progress)
  review <id> --summary <text>           in_progress -> in_review, the summary logged
  giveback <id> --reason <text>          in_progress -> todo, the reason logged
  block <id> --reason <text>             todo / in_progress / in_review -> blocked, with the reason
  unblock <id>                           blocked -> the status before
  done <id> [--summary <text>]           -> done (it leaves the backlog)
  note <id> <text>                       add a line to the task's log
  archive <id>                           move a done task to tasks/archive/<year>/ (Kodare also does this by itself
                                         after the days set in Settings)
  delete <id> --as user                  the user's: remove a task for good (its ID is never used again); Claude
                                         Code does not delete tasks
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
  --as <who>     who acts: claude (the default) or user; logged, and the agent of the one-task-in-progress rule
  --dir <path>   the tasks folder to use; otherwise that of the AI workspace of the project $KODARE_PROJECT names
                 (set in Kodare's terminals), otherwise $KODARE_AIWS/tasks, otherwise the tasks folder of the AI
                 workspace of the nearest Kodare project above the current folder
  --help         this text
  --version      the version

The command never starts Kodare and never reorders the backlog (except new --top); only new creates a missing tasks
folder. Every change is logged in the task's file; archive moves the file unchanged; archived tasks are read-only.

exit status: 0 ok, 1 problems found or refused, 2 usage error";

/// What to do.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Command {
    List {
        status: Option<Status>,
        archived: bool,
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
    Start {
        id: String,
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
    /// The task ID the command names, if any.
    pub fn id(&self) -> Option<&str> {
        match self {
            Command::Show { id, .. }
            | Command::Start { id }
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

/// A file argument that may be `-` for standard input.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Input {
    Stdin,
    File(PathBuf),
}

/// The parsed command line.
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
    "--note",
];
const SWITCHES: &[&str] = &["--json", "--top", "--archived"];

/// Parses the arguments after the program name. `Err` is the reason for a usage error.
pub fn parse<I>(args: I) -> Result<Invocation, String>
where
    I: IntoIterator,
    I::Item: Into<OsString>,
{
    let mut dir: Option<PathBuf> = None;
    let mut words: Vec<OsString> = Vec::new();
    let mut flags: Vec<(String, Option<OsString>)> = Vec::new();
    let mut it = args.into_iter().map(Into::into);
    while let Some(arg) = it.next() {
        let Some(text) = arg.to_str() else {
            words.push(arg);
            continue;
        };
        if text == "-" || !text.starts_with('-') {
            words.push(arg);
            continue;
        }
        let (name, inline) = match text.split_once('=') {
            Some((n, v)) if n.starts_with("--") => (n.to_owned(), Some(OsString::from(v))),
            _ => (text.to_owned(), None),
        };
        match name.as_str() {
            "--help" | "-h" if inline.is_none() => return Ok(Invocation::Help),
            "--version" | "-V" if inline.is_none() => return Ok(Invocation::Version),
            n if VALUED.contains(&n) => {
                let value = match inline {
                    Some(v) => v,
                    None => it.next().ok_or_else(|| format!("{name} needs a value"))?,
                };
                if value.is_empty() {
                    return Err(format!("{name} needs a value"));
                }
                if name == "--dir" {
                    if dir.replace(PathBuf::from(value)).is_some() {
                        return Err("--dir given twice".into());
                    }
                } else {
                    flags.push((name, Some(value)));
                }
            }
            n if SWITCHES.contains(&n) && inline.is_none() => flags.push((name, None)),
            _ => return Err(format!("unknown option {text}")),
        }
    }
    let mut flags = Flags(flags);
    let by = match flags.value("--as")?.as_deref() {
        None => Actor::Claude,
        Some(who) => {
            Actor::parse(who).ok_or_else(|| format!("--as takes claude or user, not {who}"))?
        }
    };
    let mut words = words.into_iter();
    let Some(name) = words.next() else {
        return Err("no command given".into());
    };
    let rest: Vec<OsString> = words.collect();
    let command = command(&name, rest, flags)?;
    Ok(Invocation::Run { dir, by, command })
}

/// The flags given, taken out by the command that accepts them; any left over is a usage error.
struct Flags(Vec<(String, Option<OsString>)>);

impl Flags {
    fn switch(&mut self, name: &str) -> bool {
        let before = self.0.len();
        self.0.retain(|(n, _)| n != name);
        before != self.0.len()
    }

    fn value(&mut self, name: &str) -> Result<Option<String>, String> {
        let mut found = None;
        let mut error = None;
        self.0.retain(|(n, v)| {
            if n != name {
                return true;
            }
            if found.is_some() {
                error = Some(format!("{name} given twice"));
            }
            match v.as_ref().and_then(|v| v.to_str()) {
                Some(v) => found = Some(v.to_owned()),
                None => error = Some(format!("{name} must be UTF-8 text")),
            }
            false
        });
        match error {
            Some(e) => Err(e),
            None => Ok(found),
        }
    }

    fn required(&mut self, name: &str, command: &str) -> Result<String, String> {
        self.value(name)?
            .ok_or_else(|| format!("{command} needs {name} <text>"))
    }

    fn done(self, command: &str) -> Result<(), String> {
        match self.0.first() {
            Some((n, _)) => Err(format!("{command} does not take {n}")),
            None => Ok(()),
        }
    }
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
            Command::List {
                status,
                archived,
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
        "start" => {
            positionals(name, &rest, 1)?;
            Command::Start { id: id(&rest)? }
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

fn positionals(command: &str, rest: &[OsString], want: usize) -> Result<(), String> {
    match rest.len().cmp(&want) {
        std::cmp::Ordering::Equal => Ok(()),
        std::cmp::Ordering::Less => Err(format!("{command} needs {want} argument(s)")),
        std::cmp::Ordering::Greater => Err(format!(
            "{command} takes {want} argument(s), not {}",
            rest.len()
        )),
    }
}

fn text(arg: &OsStr, what: &str) -> Result<String, String> {
    arg.to_str()
        .map(str::to_owned)
        .ok_or_else(|| format!("{what} must be UTF-8 text"))
}

fn input(arg: &OsStr) -> Input {
    if arg == "-" {
        Input::Stdin
    } else {
        Input::File(PathBuf::from(arg))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn run(args: &[&str]) -> Result<Invocation, String> {
        parse(args.iter().copied())
    }

    fn cmd(args: &[&str]) -> (Actor, Command) {
        match run(args) {
            Ok(Invocation::Run { by, command, .. }) => (by, command),
            other => panic!("{args:?}: {other:?}"),
        }
    }

    #[test]
    fn help_and_version_win_over_everything() {
        assert_eq!(run(&["--help"]), Ok(Invocation::Help));
        assert_eq!(run(&["list", "-h"]), Ok(Invocation::Help));
        assert_eq!(run(&["-V", "nonsense"]), Ok(Invocation::Version));
    }

    #[test]
    fn the_commands_and_their_arguments() {
        assert_eq!(
            cmd(&["list", "--status", "in_review", "--json"]).1,
            Command::List {
                status: Some(Status::InReview),
                archived: false,
                json: true
            }
        );
        assert_eq!(
            cmd(&["list", "--archived"]).1,
            Command::List {
                status: None,
                archived: true,
                json: false
            }
        );
        assert_eq!(
            cmd(&["archive", "TASK-000001"]).1,
            Command::Archive {
                id: "TASK-000001".into()
            }
        );
        assert_eq!(
            cmd(&["delete", "TASK-000001", "--as", "user"]),
            (
                Actor::User,
                Command::Delete {
                    id: "TASK-000001".into()
                }
            )
        );
        assert_eq!(cmd(&["next"]).1, Command::Next { json: false });
        assert_eq!(
            cmd(&["new", "-", "--top"]).1,
            Command::New {
                draft: Input::Stdin,
                top: true
            }
        );
        assert_eq!(
            cmd(&["start", "TASK-000001", "--as", "user"]),
            (
                Actor::User,
                Command::Start {
                    id: "TASK-000001".into()
                }
            )
        );
        assert_eq!(
            cmd(&["review", "TASK-000001", "--summary=ok"]).1,
            Command::Review {
                id: "TASK-000001".into(),
                summary: "ok".into()
            }
        );
        assert_eq!(
            cmd(&["done", "TASK-000001"]).1,
            Command::Done {
                id: "TASK-000001".into(),
                summary: None
            }
        );
        assert_eq!(
            cmd(&["note", "TASK-000001", "a note"]).1,
            Command::Note {
                id: "TASK-000001".into(),
                text: "a note".into()
            }
        );
        assert_eq!(cmd(&["start", "TASK-000001"]).0, Actor::Claude);
    }

    #[test]
    fn usage_errors() {
        for args in [
            &[][..],
            &["take"],
            &["list", "extra"],
            &["list", "--status", "doing"],
            &["list", "--top"],
            &["list", "--archived", "--status", "done"],
            &["archive"],
            &["archive", "TASK-000001", "--archived"],
            &["delete", "TASK-000001", "TASK-000002"],
            &["review", "TASK-000001"],
            &["giveback", "TASK-000001"],
            &["block", "TASK-000001"],
            &["note", "TASK-000001"],
            &["start", "TASK-000001", "--reason", "x"],
            &["start", "TASK-000001", "--as", "bot"],
            &["start"],
            &["--dir", "", "list"],
            &["--dir", "a", "--dir", "b", "list"],
            &["-x"],
        ] {
            assert!(run(args).is_err(), "{args:?} must be a usage error");
        }
    }
}
