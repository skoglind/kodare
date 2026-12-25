//! The command line, parsed by hand. Anything unknown, missing or extra is a usage error: nothing
//! is read or written.

use std::ffi::{OsStr, OsString};
use std::path::PathBuf;
use std::time::Duration;

pub use kodare_core::cli::args::Input;
use kodare_core::cli::args::{input, positionals, scan, text, Flags, Scan};

pub const USAGE: &str = "\
usage: kodare-decision [--dir <path>] <command> [<args>]

The agent's side of Kodare's decision protocol: create decisions, read their answers. The protocol is
decisions/README.md in the AI workspace. The user answers in Kodare's Decision Inbox, or, when they ask for it, in
the chat (answer).

commands:
  list [--pending] [--archived] [--json]        every decision and its status; with --archived
                                                also the decisions in decisions/archive/
  show <id> [--json]                            one decision, its active answer and earlier versions (also an
                                                archived one)
  new <draft>|-                                 create a decision from a draft without id and created_at (the
                                                command sets them); prints its ID and path
  answer <id> <file>|-                          record the answer the user gave in the chat
  validate [<file>...]                          check files, each in its own folder (without arguments: the whole
                                                decisions folder); a file not named DEC-NNNNNN.*.yaml is checked as
                                                a draft for new
  withdraw <id> [--reason <text>]               close a pending decision as withdrawn
  supersede <id> --by <id> [--reason <text>]    close a pending decision as superseded by another
  used <id> [--note <text>]                     mark that you have acted on the decision's active answer; Kodare
                                                then moves the decision to decisions/archive/
  wait <id> [--timeout <time>] [--json]         wait until the user has answered the decision, then print it as
                                                show does: run it in the background; <time> in seconds or
                                                with s, m, h (15m); exit 3 when it is still not answered then, 1
                                                when it was closed without an answer

options:
  --dir <path>   the decisions folder to use; otherwise that of the AI workspace of the project $KODARE_PROJECT
                 names (set in Kodare's terminals, read anew each time), otherwise $KODARE_AIWS/decisions, otherwise
                 the decisions folder of the AI workspace of the nearest Kodare project above the current folder
  --help         this text
  --version      the version

The command never starts Kodare and creates nothing outside the decisions folder, except that answer notes in Kodare's
config folder which files it wrote.

answer is only for a user who asks to answer in the chat. Read out one decision at a time, with its options and the
recommendation, and record exactly what the user said: never on your own initiative, never a guess, never several from
one vague answer. The file has the answers as in an answer file, and the user's own words:
  answers:
    - question_id: format
      option_ids: [json]          # other_text, text and comment as in schema/answer.schema.json
  said: \"JSON, but keep CSV for later\"
The answer counts at once. Refused: a decision that is answered (the user corrects it in Kodare) or closed.

Kodare (never this command) moves an answered, withdrawn or superseded decision into
decisions/archive/<year>/DEC-NNNNNN/ once it is marked used, otherwise after 30 days; its files keep their
names and bytes, its ID stays taken, and list --archived and show still read it. An archived decision
is read-only: to reconsider it, create a new decision with supersedes.

list and show mark each answer \"answered in Kodare\" when Kodare on this machine recorded writing that file,
\"answered in the chat\" when answer wrote it on this machine (it is the user's: act on it), else
\"external — no Kodare record on this machine\" (by hand, by an agent, shipped with the repository, or answered on
another machine): ask the user to confirm an external answer before acting on it. validate names a file Git left
conflict markers in (merge_conflict).

When the user answers or corrects a decision in Kodare, Kodare tells the project's agent (\"Kodare: DEC-000012
answered — read it with kodare-decision show DEC-000012\") at its next step while it works, at once
when it is idle. wait is for waiting on purpose.

exit status: 0 ok, 1 problems found or refused, 2 usage error; wait: 3 still not answered at --timeout";

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Command {
    List {
        pending: bool,
        archived: bool,
        json: bool,
    },
    Show {
        id: String,
        json: bool,
    },
    Validate {
        files: Vec<PathBuf>,
    },
    New {
        draft: Input,
    },
    Answer {
        id: String,
        input: Input,
    },
    Withdraw {
        id: String,
        reason: Option<String>,
    },
    Supersede {
        id: String,
        by: String,
        reason: Option<String>,
    },
    Used {
        id: String,
        note: Option<String>,
    },
    Wait {
        id: String,
        /// None: until the decision is settled.
        timeout: Option<Duration>,
        json: bool,
    },
}

impl Command {
    /// Something in the folder.
    pub fn changes(&self) -> bool {
        !matches!(
            self,
            Command::List { .. }
                | Command::Show { .. }
                | Command::Validate { .. }
                | Command::Wait { .. }
        )
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Invocation {
    Help,
    Version,
    Run {
        dir: Option<PathBuf>,
        command: Command,
    },
}

/// Without the program name. `Err` is the reason for a usage error.
pub fn parse<I>(args: I) -> Result<Invocation, String>
where
    I: IntoIterator,
    I::Item: Into<OsString>,
{
    let scanned = match scan(
        args,
        &["--dir", "--by", "--reason", "--note", "--timeout"],
        &["--pending", "--archived", "--json"],
    )? {
        Scan::Help => return Ok(Invocation::Help),
        Scan::Version => return Ok(Invocation::Version),
        Scan::Args(scanned) => scanned,
    };
    let dir = scanned.dir;
    let mut words = scanned.words.into_iter();
    let Some(name) = words.next() else {
        return Err("no command given".into());
    };
    let rest: Vec<OsString> = words.collect();
    let command = command(&name, rest, scanned.flags)?;
    Ok(Invocation::Run { dir, command })
}

fn command(name: &OsStr, rest: Vec<OsString>, mut flags: Flags) -> Result<Command, String> {
    let name = name
        .to_str()
        .ok_or_else(|| format!("unknown command {}", name.to_string_lossy()))?;
    let command = match name {
        "list" => {
            positionals(name, &rest, 0)?;
            Command::List {
                pending: flags.switch("--pending"),
                archived: flags.switch("--archived"),
                json: flags.switch("--json"),
            }
        }
        "show" => {
            positionals(name, &rest, 1)?;
            Command::Show {
                id: text(&rest[0], "the ID")?,
                json: flags.switch("--json"),
            }
        }
        "validate" => Command::Validate {
            files: rest.iter().map(PathBuf::from).collect(),
        },
        "new" => {
            positionals(name, &rest, 1)?;
            Command::New {
                draft: input(&rest[0]),
            }
        }
        "answer" => {
            positionals(name, &rest, 2)?;
            Command::Answer {
                id: text(&rest[0], "the ID")?,
                input: input(&rest[1]),
            }
        }
        "withdraw" => {
            positionals(name, &rest, 1)?;
            Command::Withdraw {
                id: text(&rest[0], "the ID")?,
                reason: flags.value("--reason")?,
            }
        }
        "supersede" => {
            positionals(name, &rest, 1)?;
            let by = flags
                .value("--by")?
                .ok_or_else(|| "supersede needs --by <id>".to_owned())?;
            Command::Supersede {
                id: text(&rest[0], "the ID")?,
                by,
                reason: flags.value("--reason")?,
            }
        }
        "used" => {
            positionals(name, &rest, 1)?;
            Command::Used {
                id: text(&rest[0], "the ID")?,
                note: flags.value("--note")?,
            }
        }
        "wait" => {
            positionals(name, &rest, 1)?;
            let timeout = match flags.value("--timeout")? {
                Some(t) => Some(crate::wait::parse_timeout(&t)?),
                None => None,
            };
            Command::Wait {
                id: text(&rest[0], "the ID")?,
                timeout,
                json: flags.switch("--json"),
            }
        }
        other => return Err(format!("unknown command {other}")),
    };
    flags.done(name)?;
    Ok(command)
}
